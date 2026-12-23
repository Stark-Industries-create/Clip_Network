import type { StoryBeat, ZoomRhythm } from '@clip-network/shared';
import { timedWords, type TimedSpeechCue } from './caption-engine.js';
import { planColdOpen } from './cold-open.js';
import { editedDuration, fillerRanges, mapTime, partOffsets, remapCues, subtractRanges, withoutFillers, type TimeRange } from './edit-plan.js';
import { speechTrim, type ZoomShot } from './short-edit.js';
import { planStoryBeats } from './story-beats.js';

/**
 * The edit timeline: which parts of the cut are kept and where every word lands in the finished clip. The render,
 * the editor preview and the timeline export all build it with `planEditTimeline` from the same inputs, so a
 * change to the captions (a fixed word, a comma) can never change the clip's length in one place and not the other.
 */

export interface EditTimelineInput {
  /** Length of the cut before any edit (clip seconds). */
  durationSec: number;
  /** The parts the pause plan keeps (clip seconds), when the style removes pauses and the plan is known. */
  pauseParts?: readonly TimeRange[] | null;
  /**
   * The parts of the audio that are not silent (clip seconds; the pause plan's parts). They keep a reaction
   * after the last word, or right before the first, when the clip is trimmed to its speech. Unknown: words only.
   */
  sound?: readonly TimeRange[] | null;
  /** Stretches cut by hand in the editor (clip seconds). */
  cuts?: readonly TimeRange[];
  /** The clip's words (clip seconds): typed captions when there are any, otherwise the recogniser's. */
  cues?: readonly TimedSpeechCue[] | null;
  /** Original speech drives cuts. Omit for a single speech track, pass null for display-only captions. */
  sourceCues?: readonly TimedSpeechCue[] | null;
  removeFillers?: boolean;
  zoomRhythm?: ZoomRhythm;
  /** Overlap at every join when the style blends its cuts. */
  transitionSec?: number;
  /** Open with a short repeat of the peak line (planColdOpen). Off unless asked for. */
  coldOpen?: boolean;
  /** The creator's key words, which weigh in when the story beats pick the peak line. */
  keywords?: readonly string[];
}

export interface EditTimeline {
  /** The kept parts (clip seconds), in order. Always at least one. Each plays once, after any cold open. */
  parts: TimeRange[];
  /** The cold open: parts of the clip (inside the kept parts) played first, repeating the peak line; null without one. */
  coldOpen: TimeRange[] | null;
  /** Every part in the order the finished clip plays them: the cold open's, then the kept parts. */
  segments: TimeRange[];
  /** Where the kept parts start on the finished timeline (0 without a cold open). */
  bodyOffsetSec: number;
  /** Whether finished time differs from clip time (something cut, or a cold open in front). */
  cut: boolean;
  /** Overlap at each join (0 with one segment). */
  blendSec: number;
  durationSec: number;
  /** The words with fillers taken out (clip seconds), or null without words. */
  cues: TimedSpeechCue[] | null;
  /** The same words on the finished timeline (a cold open's words twice: in it, then in their place). */
  finishedCues: TimedSpeechCue[] | null;
  /** Audible events are independent of hidden caption text. */
  finishedSpeech: TimedSpeechCue[] | null;
  fillersCut: number;
  /** Seconds the speech trim removed (the lead before the first word and the tail after the last). */
  trimmedSec: number;
  /** Story beats of the kept parts on the finished timeline (after any cold open), or empty without words. */
  beats: StoryBeat[];
  /** A clip time on the finished timeline (its place in the kept parts, never the cold open's copy), or null when it was cut. */
  toFinished: (t: number) => number | null;
}

/** How the finished clip plays a cut: any cold open first, then the kept parts each once and in order. */
export interface FinishedOrder {
  segments: TimeRange[];
  bodyOffsetSec: number;
  blendSec: number;
  durationSec: number;
  /** Cues (clip seconds) on the finished timeline: those in the cold open, then all of them in their place. */
  remap: (cues: readonly TimedSpeechCue[]) => TimedSpeechCue[];
  toFinished: (t: number) => number | null;
}

const shiftCue = (cue: TimedSpeechCue, by: number, until = Infinity): TimedSpeechCue | null => {
  const startSec = round(cue.startSec + by);
  const endSec = round(Math.min(until, cue.endSec + by));
  if (endSec - startSec < 0.05) return null;
  const words = cue.words?.flatMap((word) => {
    const from = round(word.startSec + by);
    const to = round(Math.min(until, word.endSec + by));
    return to - from < 0.02 ? [] : [{ ...word, startSec: from, endSec: to }];
  });
  if (words && cue.words?.length && !words.length) return null;
  return { ...cue, startSec, endSec, ...(words ? { words } : {}) };
};

/**
 * The finished order of kept `parts` behind an optional cold open (clip seconds). Every join, the cold open's
 * included, blends by `transitionSec` when there is more than one segment. Shared by the plan and by readers of a
 * stored version (the timeline export), so both lay the clip out the same way.
 */
export function finishedOrder(parts: readonly TimeRange[], coldOpen: readonly TimeRange[] | null, transitionSec = 0): FinishedOrder {
  const teaser = coldOpen?.length ? [...coldOpen] : [];
  const segments = [...teaser, ...parts];
  const blendSec = segments.length > 1 ? transitionSec : 0;
  const bodyOffsetSec = teaser.length ? partOffsets(segments, blendSec)[teaser.length]! : 0;
  const durationSec = editedDuration(segments, blendSec);
  return {
    segments, bodyOffsetSec, blendSec, durationSec,
    remap: (cues) => {
      const body = remapCues(cues, parts, blendSec).flatMap((cue) => (bodyOffsetSec ? shiftCue(cue, bodyOffsetSec) ?? [] : [cue]));
      if (!teaser.length) return body;
      // The cold open's words end where the clip's own begin: during a blend both are heard, but two captions would
      // stand on top of each other.
      const until = Math.min(bodyOffsetSec + blendSec, ...body.map((cue) => cue.startSec));
      return [...remapCues(cues, teaser, blendSec).flatMap((cue) => shiftCue(cue, 0, until) ?? []), ...body];
    },
    toFinished: (t) => {
      const at = mapTime(t, parts, blendSec);
      return at === null ? null : round(at + bodyOffsetSec);
    },
  };
}

const total = (ranges: readonly TimeRange[]) => ranges.reduce((sum, range) => sum + range.endSec - range.startSec, 0);
const round = (value: number) => Math.round(value * 1000) / 1000;

/**
 * Kept parts long enough for the transition on both sides: ffmpeg's xfade waits forever for picture a shorter part does
 * not have, holding every frame meanwhile. A short part without a word goes; one with a word is joined to the nearer
 * neighbour by keeping the gap between them. Null when an editor's cut is in that gap: then only straight cuts work.
 */
export function partsForBlend(parts: readonly TimeRange[], blendSec: number, speech: readonly TimedSpeechCue[] | null,
  cuts: readonly TimeRange[] = []): TimeRange[] | null {
  const kept = parts.map((part) => ({ ...part }));
  if (blendSec <= 0) return kept;
  const needed = blendSec * 2 + 0.05;
  const words = speech?.flatMap((cue) => timedWords(cue)) ?? null;
  while (kept.length > 1) {
    const index = kept.findIndex((part) => part.endSec - part.startSec < needed);
    if (index < 0) break;
    const part = kept[index]!;
    if (words && !words.some((word) => Math.min(word.endSec, part.endSec) - Math.max(word.startSec, part.startSec) > 0.03)) {
      kept.splice(index, 1);
      continue;
    }
    // The gap before part `at` closes when that part joins the one ahead of it.
    const gaps = [index, index + 1].filter((at) => at > 0 && at < kept.length)
      .map((at) => ({ at, startSec: kept[at - 1]!.endSec, endSec: kept[at]!.startSec }))
      .filter((gap) => !cuts.some((cut) => cut.startSec < gap.endSec - 0.001 && gap.startSec < cut.endSec - 0.001))
      .sort((a, b) => (a.endSec - a.startSec) - (b.endSec - b.startSec));
    if (!gaps.length) return null;
    const { at } = gaps[0]!;
    kept.splice(at - 1, 2, { startSec: kept[at - 1]!.startSec, endSec: kept[at]!.endSec });
  }
  return kept;
}

/**
 * Plans the edit in the order the render applies it: pauses, the editor's cuts, filler words, then the trim to
 * the first and last word (with a zoom rhythm). Returns null when the editor's cuts leave nothing.
 */
export function planEditTimeline(input: EditTimelineInput): EditTimeline | null {
  const durationSec = round(input.durationSec);
  const whole: TimeRange[] = [{ startSec: 0, endSec: durationSec }];
  let parts: TimeRange[] = input.pauseParts?.length ? [...input.pauseParts] : whole;
  if (input.cuts?.length) {
    parts = subtractRanges(parts, input.cuts);
    if (!parts.length) return null;
  }
  let cues = input.cues ? [...input.cues] : null;
  let speech = input.sourceCues === undefined ? cues : input.sourceCues;
  let fillersCut = 0;
  if (input.removeFillers && speech) {
    const fillers = fillerRanges(speech);
    const kept = fillers.length ? subtractRanges(parts, fillers) : parts;
    if (kept.length && fillers.length) {
      fillersCut = fillers.length;
      parts = kept;
      // Separate display captions lose only the words inside actual cuts, via remapCues.
      const cleaned = withoutFillers(speech);
      if (!input.sourceCues || input.cues === input.sourceCues) cues = cleaned;
      speech = cleaned;
    }
  }
  let trimmedSec = 0;
  if (input.zoomRhythm && input.zoomRhythm !== 'OFF' && speech?.length) {
    const trims = speechTrim(speech, durationSec, input.sound);
    const kept = trims.length ? subtractRanges(parts, trims) : parts;
    const removed = total(parts) - total(kept);
    if (kept.length && removed > 0.05) {
      parts = kept;
      trimmedSec = round(removed);
    }
  }
  const blendable = partsForBlend(parts, input.transitionSec ?? 0, speech, input.cuts ?? []);
  const transitionSec = blendable ? input.transitionSec ?? 0 : 0;
  parts = blendable ?? parts;
  const trimmed = parts.length > 1 || parts[0]!.startSec > 0.001 || parts[0]!.endSec < durationSec - 0.001;
  const bodyBlend = parts.length > 1 ? transitionSec : 0;
  const kept = parts;
  const bodyCues = cues && trimmed ? remapCues(cues, kept, bodyBlend) : cues;
  const bodyDuration = trimmed ? editedDuration(parts, bodyBlend) : durationSec;
  const bodyBeats = bodyCues ? planStoryBeats(bodyCues, bodyDuration, input.keywords ?? []) : [];
  // The repeat is chosen on the kept parts alone, from the same words and beats the render reads.
  const teaser = input.coldOpen && bodyCues
    ? planColdOpen({ parts: kept, blendSec: bodyBlend, bodyCues, beats: bodyBeats, bodyDurationSec: bodyDuration })?.parts ?? null
    : null;
  const cut = trimmed || teaser !== null;
  const order = finishedOrder(kept, teaser, transitionSec);
  const shiftBeat = (beat: StoryBeat) => ({ ...beat, startSec: round(beat.startSec + order.bodyOffsetSec), endSec: round(beat.endSec + order.bodyOffsetSec) });
  return {
    parts, coldOpen: teaser, segments: order.segments, bodyOffsetSec: order.bodyOffsetSec,
    cut, blendSec: order.blendSec, durationSec: cut ? order.durationSec : durationSec, cues, fillersCut, trimmedSec,
    finishedCues: cues && cut ? order.remap(cues) : cues,
    finishedSpeech: speech && cut ? order.remap(speech) : speech ? [...speech] : null,
    beats: teaser ? bodyBeats.map(shiftBeat) : bodyBeats,
    toFinished: (t) => (cut ? order.toFinished(t) : t),
  };
}

/** The moments that compete for the viewer's eye: zoom shots, older single punch-ins and emoji stickers. */
export interface EmphasisPlan<S extends { atSec: number; durationSec: number }> {
  zoomShots: ZoomShot[];
  punchIns: { startSec: number; endSec: number }[];
  stickers: S[];
}

const overlaps = (a: TimeRange, b: TimeRange) => a.startSec < b.endSec && b.startSec < a.endSec;

/**
 * One visual emphasis at a time. A cutaway takes the whole frame, so a punch-in under it is wasted and a sticker
 * on it competes; a big punch-in carries the moment, so a sticker during it is left out. Precedence: cutaway,
 * punch-in, sticker. A punch-in under a cutaway falls back to the rhythm's tight shot (the first shot's zoom), so
 * the framing still changes on that phrase. Finished-clip seconds throughout.
 */
export function coordinateEmphasis<S extends { atSec: number; durationSec: number }>(
  plan: EmphasisPlan<S>, cutaways: readonly TimeRange[],
): EmphasisPlan<S> {
  const top = Math.max(1, ...plan.zoomShots.map((shot) => shot.zoom));
  const rest = plan.zoomShots[0]?.zoom ?? 1;
  const isPunch = (shot: ZoomShot, index: number) => index > 0 && top > rest && shot.zoom === top;
  const zoomShots = plan.zoomShots.map((shot, index) => (isPunch(shot, index) && cutaways.some((c) => overlaps(c, shot))
    ? { ...shot, zoom: rest } : shot));
  const punchIns = plan.punchIns.filter((punch) => !cutaways.some((c) => overlaps(c, punch)));
  const busy: TimeRange[] = [...cutaways, ...zoomShots.filter(isPunch), ...punchIns];
  const stickers = plan.stickers.filter((sticker) =>
    !busy.some((range) => overlaps(range, { startSec: sticker.atSec, endSec: sticker.atSec + sticker.durationSec })));
  return { zoomShots, punchIns, stickers };
}

/** One editorial check on a finished edit. */
export interface EditCheck {
  /** HOOK to CAPTION_PACE come from the plan (reviewEdit); LOUDNESS, DEAD_PICTURE and SAFE_ZONE from the finished MP4 (reviewFinishedRender); MUSIC_LEVEL from the render's stem meters (reviewMusicLevel). */
  id: 'HOOK' | 'FRAMING' | 'VISUAL_CHANGE' | 'ENDING' | 'CAPTION_PACE' | 'LOUDNESS' | 'DEAD_PICTURE' | 'SAFE_ZONE' | 'MUSIC_LEVEL';
  ok: boolean;
  /** Plain-language result a person reads on the clip page. */
  detail: string;
  /** The measurement behind it (seconds; words for CAPTION_PACE; LUFS for LOUDNESS); absent on checks stored before it was kept. */
  value?: number;
  /** Where in the finished clip it applies (seconds), when it is one stretch. */
  atSec?: number;
}

export interface EditReviewInput {
  durationSec: number;
  /** Words on the finished timeline, or null when the clip has none timed. */
  finishedCues: readonly TimedSpeechCue[] | null;
  /** The recording is shown whole between blurred bands (a letterboxed wide shot). */
  letterboxed: boolean;
  /** Gameplay keeps its whole picture on purpose (the HUD sits at the edges). */
  gameplay: boolean;
  /** Full-frame inserts over an otherwise wide picture. */
  closeUps?: readonly TimeRange[];
  /** Times (finished seconds) where the picture changes: joins, zoom and speaker shot changes, cutaway edges. */
  visualChanges: readonly number[];
  /** Words shown at once on a caption page (words per line times lines), or 0 without captions. */
  wordsPerPage: number;
}

/** Longest the picture may stay the same before the check flags it. */
export const STATIC_LIMIT_SEC = 6;
/** Longest a clip may run past its last word before the check flags it (a reaction can take a couple of seconds). */
export const LONG_ENDING_SEC = 3;

const round2 = (value: number) => Math.round(value * 100) / 100;
const sec = (value: number) => `${(Math.round(value * 10) / 10).toFixed(1)} s`;

/**
 * Editorial checks measured from the plan itself: how soon the first word lands, whether the subject fills the
 * frame, how long the picture goes without changing, how the clip ends and how many words each caption shows.
 * They describe the edit; they do not judge the story, and their limits are starting points to calibrate against
 * clips people have reviewed.
 */
export function reviewEdit(input: EditReviewInput): EditCheck[] {
  const checks: EditCheck[] = [];
  const words = (input.finishedCues ?? []).flatMap((cue) => timedWords(cue)).filter((word) => word.endSec > word.startSec);
  if (words.length) {
    const first = Math.min(...words.map((word) => word.startSec));
    checks.push(first <= 1
      ? { id: 'HOOK', ok: true, detail: `First word at ${sec(first)}.`, value: round2(first), atSec: 0 }
      : { id: 'HOOK', ok: false, detail: `First word at ${sec(first)}. Viewers decide in the first second, so start closer to the line.`, value: round2(first), atSec: 0 });
  }
  const wideSec = input.letterboxed
    ? total(subtractRanges([{ startSec: 0, endSec: input.durationSec }], input.closeUps ?? [])) : 0;
  checks.push(wideSec > 0 && !input.gameplay
    ? { id: 'FRAMING', ok: false, detail: `Wide framing with blurred bands for ${sec(wideSec)}. Check the crop or speaker framing.`, value: round2(wideSec) }
    : { id: 'FRAMING', ok: true, detail: wideSec > 0 ? 'Whole gameplay picture kept, with its HUD.' : 'The picture fills the frame.', value: 0 });
  const marks = [0, ...[...input.visualChanges, ...(input.closeUps ?? []).flatMap((shot) => [shot.startSec, shot.endSec])].filter((t) => t > 0.05 && t < input.durationSec - 0.05), input.durationSec].sort((a, b) => a - b);
  let longest = 0;
  let longestAt = 0;
  for (let index = 1; index < marks.length; index += 1) {
    if (marks[index]! - marks[index - 1]! > longest) { longest = marks[index]! - marks[index - 1]!; longestAt = marks[index - 1]!; }
  }
  checks.push(longest <= STATIC_LIMIT_SEC
    ? { id: 'VISUAL_CHANGE', ok: true, detail: `Longest planned shot lasts ${sec(longest)}.`, value: round2(longest), atSec: round2(longestAt) }
    : { id: 'VISUAL_CHANGE', ok: false, detail: `No planned shot change for ${sec(longest)}. A reframe or cutaway every few seconds keeps attention.`, value: round2(longest), atSec: round2(longestAt) });
  if (words.length) {
    const tail = Math.max(0, input.durationSec - Math.max(...words.map((word) => word.endSec)));
    const tailAt = round2(input.durationSec - tail);
    checks.push(tail <= LONG_ENDING_SEC
      ? { id: 'ENDING', ok: true, detail: `Ends ${sec(tail)} after the last word.`, value: round2(tail), atSec: tailAt }
      : { id: 'ENDING', ok: false, detail: `Runs ${sec(tail)} past the last word. End on the line or the reaction to it.`, value: round2(tail), atSec: tailAt });
  }
  if (input.wordsPerPage > 0) {
    checks.push(input.wordsPerPage <= 6
      ? { id: 'CAPTION_PACE', ok: true, detail: `Captions show up to ${input.wordsPerPage} words at once.`, value: input.wordsPerPage }
      : { id: 'CAPTION_PACE', ok: false, detail: `Captions show up to ${input.wordsPerPage} words at once. Two to four read faster.`, value: input.wordsPerPage });
  }
  return checks;
}
