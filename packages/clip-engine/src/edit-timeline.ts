import type { ZoomRhythm } from '@clip-network/shared';
import { timedWords, type TimedSpeechCue } from './caption-engine.js';
import { editedDuration, fillerRanges, mapTime, remapCues, subtractRanges, withoutFillers, type TimeRange } from './edit-plan.js';
import { speechTrim, type ZoomShot } from './short-edit.js';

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
}

export interface EditTimeline {
  /** The kept parts (clip seconds), in order. Always at least one. */
  parts: TimeRange[];
  /** Whether anything was cut: without a cut, finished time is clip time. */
  cut: boolean;
  /** Overlap at each join (0 with one part). */
  blendSec: number;
  durationSec: number;
  /** The words with fillers taken out (clip seconds), or null without words. */
  cues: TimedSpeechCue[] | null;
  /** The same words on the finished timeline. */
  finishedCues: TimedSpeechCue[] | null;
  /** Audible events are independent of hidden caption text. */
  finishedSpeech: TimedSpeechCue[] | null;
  fillersCut: number;
  /** Seconds the speech trim removed (the lead before the first word and the tail after the last). */
  trimmedSec: number;
  /** A clip time on the finished timeline, or null when it was cut. */
  toFinished: (t: number) => number | null;
}

const total = (ranges: readonly TimeRange[]) => ranges.reduce((sum, range) => sum + range.endSec - range.startSec, 0);
const round = (value: number) => Math.round(value * 1000) / 1000;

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
  const cut = parts.length > 1 || parts[0]!.startSec > 0.001 || parts[0]!.endSec < durationSec - 0.001;
  const blendSec = parts.length > 1 ? input.transitionSec ?? 0 : 0;
  const kept = parts;
  const finishedCues = cues && cut ? remapCues(cues, kept, blendSec) : cues;
  return {
    parts, cut, blendSec, durationSec: cut ? editedDuration(parts, blendSec) : durationSec, cues, fillersCut, trimmedSec,
    finishedCues,
    finishedSpeech: speech && cut ? remapCues(speech, kept, blendSec) : speech ? [...speech] : null,
    toFinished: (t) => (cut ? mapTime(t, kept, blendSec) : t),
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
