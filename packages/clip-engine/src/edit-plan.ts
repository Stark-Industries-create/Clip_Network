import { wordCardEvents, type WordCard } from './word-cards.js';
import { withScriptFonts } from './script-fonts.js';
import type { TemplateLook, Transition } from '@clip-network/shared';
import { sequenceEvents, studioEvents, type StudioBeat } from './studio-scenes.js';
import { looksPortuguese, PORTUGUESE_STOP_WORDS } from '@clip-network/shared';
import { timedWords, type TimedSpeechCue } from './caption-engine.js';
import { atHeight, VERTICAL_FRAME, type FrameSize } from './frame.js';
import { isStopWord, starIndex } from './styled-edit.js';

/**
 * Edit plans that change the clip's timeline: jump cuts (pauses removed), the transitions between the
 * kept parts, cutaway (B-roll) moments and animated template graphics. Everything here is pure; the
 * renderer turns it into FFmpeg filters.
 */

export interface TimeRange { startSec: number; endSec: number }

/** Pauses shorter than this stay. */
export const MIN_PAUSE_SEC = 0.6;
/** Silence kept on each side of a cut, so words are not clipped. */
export const PAUSE_PADDING_SEC = 0.12;
/** Kept parts shorter than this are not split off (the pause before them stays instead). */
export const MIN_PART_SEC = 0.8;
/** At most this many cuts per clip. */
export const MAX_CUTS = 24;

/** How long each transition takes, in seconds (0: a straight cut). */
export const TRANSITION_SEC: Record<Transition, number> = { CUT: 0, FADE: 0.3, FADE_BLACK: 0.35, FLASH: 0.2, SLIDE: 0.3, ZOOM: 0.3 };
/** FFmpeg `xfade` names for each transition. */
export const XFADE_NAMES: Record<Exclude<Transition, 'CUT'>, string> = {
  FADE: 'fade', FADE_BLACK: 'fadeblack', FLASH: 'fadewhite', SLIDE: 'slideleft', ZOOM: 'zoomin',
};

const round = (value: number) => Math.round(value * 1000) / 1000;

/** Reads `silencedetect` output ("silence_start: 1.2" / "silence_end: 2.0") into clip-relative ranges. */
export function parseSilences(stderr: string, clipDurationSec: number): TimeRange[] {
  const silences: TimeRange[] = [];
  let start: number | null = null;
  for (const line of stderr.split('\n')) {
    const begin = /silence_start:\s*(-?[\d.]+)/.exec(line);
    if (begin) { start = Math.max(0, Number(begin[1])); continue; }
    const end = /silence_end:\s*([\d.]+)/.exec(line);
    if (end && start !== null) {
      silences.push({ startSec: start, endSec: Math.min(clipDurationSec, Number(end[1])) });
      start = null;
    }
  }
  // A silence still open at the end of the clip runs to the end.
  if (start !== null && start < clipDurationSec) silences.push({ startSec: start, endSec: clipDurationSec });
  return silences.filter((range) => Number.isFinite(range.startSec) && Number.isFinite(range.endSec) && range.endSec > range.startSec);
}

/**
 * The parts of the clip to keep once long pauses are cut out. Lead-in and tail silence is trimmed too.
 * Returns one range covering the whole clip when nothing worth cutting was found.
 */
export function planJumpCuts(silences: readonly TimeRange[], clipDurationSec: number, transitionSec = 0): TimeRange[] {
  const minPart = Math.max(MIN_PART_SEC, transitionSec * 2 + 0.2);
  const cuts = silences
    .filter((silence) => silence.endSec - silence.startSec >= MIN_PAUSE_SEC - 1e-6)
    .map((silence) => ({
      startSec: silence.startSec <= 0.05 ? 0 : silence.startSec + PAUSE_PADDING_SEC,
      endSec: silence.endSec >= clipDurationSec - 0.05 ? clipDurationSec : silence.endSec - PAUSE_PADDING_SEC,
    }))
    .filter((cut) => cut.endSec - cut.startSec >= 0.2)
    .sort((a, b) => a.startSec - b.startSec);
  const kept: TimeRange[] = [];
  let cursor = 0;
  let made = 0;
  for (const cut of cuts) {
    if (made >= MAX_CUTS) break;
    // Too short a part before this cut: keep the pause instead of cutting.
    if (cut.startSec > 0 && cut.startSec - cursor < minPart) continue;
    if (cut.startSec > cursor) kept.push({ startSec: cursor, endSec: cut.startSec });
    cursor = Math.max(cursor, cut.endSec);
    made += 1;
  }
  if (clipDurationSec - cursor >= minPart) kept.push({ startSec: cursor, endSec: clipDurationSec });
  const removed = clipDurationSec - kept.reduce((sum, part) => sum + part.endSec - part.startSec, 0);
  if (!kept.length || removed < 0.5) return [{ startSec: 0, endSec: clipDurationSec }];
  return kept.map((part) => ({ startSec: round(part.startSec), endSec: round(part.endSec) }));
}

/** Hesitation sounds cut by `removeFillers`. Only sounds that are never real words: "like" or "so" stay. */
const FILLER = /^(u+m+|u+h+m*|e+r+m*|a+h+|h+m+|m+h*m+)$/i;
/**
 * Portuguese hesitations: "hum", "ahn", "hã", "eh" and a drawn-out "éé". A single "é" is the verb ("it is") and
 * stays. Only cut in speech that reads as Portuguese, where "hum" is never the English verb.
 */
const PORTUGUESE_FILLER = /^(h+u+m+|a+h+n+|h+ã+|ã+h+|e+h+|é{2,}|e{3,})$/i;
const bare = (text: string) => text.trim().replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
/** Whether a recognised word is a hesitation sound; with `portuguese`, Portuguese ones count too. */
export function isFillerWord(text: string, portuguese?: unknown) {
  const word = bare(text);
  return FILLER.test(word) || (portuguese === true && PORTUGUESE_FILLER.test(word));
}
/** Whether a clip's words read as Portuguese, so its hesitations are cut too. */
const portugueseSpeech = (cues: readonly TimedSpeechCue[]) => looksPortuguese(cues.map((cue) => cue.text).join(' '));

/**
 * The stretches to cut for filler words, from the caption word timings: each filler and the short gap after it
 * (up to 0.3 s), so the cut lands where the next word starts. Cues without word timings give nothing.
 */
export function fillerRanges(cues: readonly TimedSpeechCue[]): TimeRange[] {
  const words = cues.flatMap((cue) => cue.words ?? []);
  const portuguese = portugueseSpeech(cues);
  const ranges: TimeRange[] = [];
  words.forEach((word, index) => {
    if (!isFillerWord(word.text, portuguese) || word.endSec <= word.startSec) return;
    const next = words[index + 1];
    const endSec = next && next.startSec > word.endSec ? Math.min(next.startSec, word.endSec + 0.3) : word.endSec;
    ranges.push({ startSec: round(Math.max(0, word.startSec - 0.02)), endSec: round(endSec) });
  });
  return ranges;
}

/** The cues with filler words taken out of their words and text; cues left empty are dropped. */
export function withoutFillers(cues: readonly TimedSpeechCue[]): TimedSpeechCue[] {
  const portuguese = portugueseSpeech(cues);
  const isFiller = (text: string) => isFillerWord(text, portuguese);
  return cues.flatMap((cue) => {
    const tokens = cue.text.split(/\s+/).filter(Boolean);
    const kept = tokens.filter((token) => !isFiller(token));
    if (kept.length === tokens.length) return [cue];
    let text = kept.join(' ').replace(/^[,.\s]+/, '');
    if (!text) return [];
    // A sentence that opened with "Um," opens with its next word, capitalised like the filler was.
    if (tokens[0] && isFiller(tokens[0]) && /^\p{Lu}/u.test(tokens[0])) text = text.charAt(0).toUpperCase() + text.slice(1);
    const words = cue.words?.filter((word) => !isFiller(word.text));
    return [{ ...cue, text, ...(words ? { words } : {}) }];
  });
}

/** Where each kept part starts in the finished clip, with `transitionSec` of overlap at every join. */
export function partOffsets(parts: readonly TimeRange[], transitionSec = 0): number[] {
  const offsets: number[] = [];
  let at = 0;
  for (const part of parts) {
    offsets.push(round(at));
    at += part.endSec - part.startSec - transitionSec;
  }
  return offsets;
}

/** Length of the finished clip. */
export function editedDuration(parts: readonly TimeRange[], transitionSec = 0) {
  return round(parts.reduce((sum, part) => sum + part.endSec - part.startSec, 0) - Math.max(0, parts.length - 1) * transitionSec);
}

/**
 * Maps a time in the original clip to the finished clip. Times inside a removed pause snap forward to
 * the next kept part (`snap: 'next'`) or back to the end of the previous one (`'previous'`), or give null.
 */
export function mapTime(t: number, parts: readonly TimeRange[], transitionSec = 0, snap: 'next' | 'previous' | 'none' = 'none'): number | null {
  if (!parts.length) return null;
  const offsets = partOffsets(parts, transitionSec);
  if (t < parts[0]!.startSec) return snap === 'next' ? 0 : null;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (t >= part.startSec - 1e-6 && t <= part.endSec + 1e-6) {
      return round(offsets[index]! + Math.min(part.endSec, Math.max(part.startSec, t)) - part.startSec);
    }
    const next = parts[index + 1];
    if (next && t > part.endSec && t < next.startSec) {
      if (snap === 'next') return offsets[index + 1]!;
      if (snap === 'previous') return round(offsets[index]! + part.endSec - part.startSec);
      return null;
    }
  }
  return snap === 'previous' ? editedDuration(parts, transitionSec) : null;
}

/** Caption cues on the finished timeline; cues that fall entirely inside a removed pause are dropped. */
export function remapCues(cues: readonly TimedSpeechCue[], parts: readonly TimeRange[], transitionSec = 0): TimedSpeechCue[] {
  const out: TimedSpeechCue[] = [];
  // Only what overlaps a kept part stays: with a transition, something wholly inside a removed range would
  // otherwise land in the overlap where the parts blend.
  const kept = (from: number, to: number) => parts.some((part) => to > part.startSec + 0.001 && from < part.endSec - 0.001);
  for (const cue of cues) {
    if (!kept(cue.startSec, cue.endSec)) continue;
    const start = mapTime(cue.startSec, parts, transitionSec, 'next');
    const end = mapTime(cue.endSec, parts, transitionSec, 'previous');
    if (start === null || end === null || end - start < 0.05) continue;
    // Word timings move too (words inside a removed part are dropped), so word-by-word captions stay in sync.
    const words = cue.words?.flatMap((word) => {
      if (!kept(word.startSec, word.endSec)) return [];
      const from = mapTime(word.startSec, parts, transitionSec, 'next');
      const to = mapTime(word.endSec, parts, transitionSec, 'previous');
      return from === null || to === null || to - from < 0.02 ? [] : [{ ...word, startSec: from, endSec: to }];
    });
    if (words && cue.words?.length && !words.length) continue;
    out.push({ ...cue, startSec: start, endSec: end, ...(words ? { words, text: words.length === cue.words!.length ? cue.text : words.map((w) => w.text).join(' ') } : {}) });
  }
  return out;
}

/** The parts of `parts` left after removing `cuts` (both sorted, clip seconds); pieces under 0.1 s are dropped. */
export function subtractRanges(parts: readonly TimeRange[], cuts: readonly TimeRange[]): TimeRange[] {
  let kept = parts.map((part) => ({ ...part }));
  for (const cut of cuts) {
    kept = kept.flatMap((part) => {
      if (cut.endSec <= part.startSec || cut.startSec >= part.endSec) return [part];
      return [{ startSec: part.startSec, endSec: cut.startSec }, { startSec: cut.endSec, endSec: part.endSec }]
        .filter((piece) => piece.endSec - piece.startSec >= 0.1);
    });
  }
  return kept.map((part) => ({ startSec: round(part.startSec), endSec: round(part.endSec) }));
}

/**
 * A close-up's follow points on the finished timeline. Where a removed part joins, the frame is at once where the face
 * is after it (halfway through a transition), instead of gliding there from where it was before.
 */
function pathOverParts(path: ReadonlyArray<readonly [number, number]>, shot: { start: number; end: number },
  parts: readonly TimeRange[], transitionSec: number): [number, number][] {
  const offsets = partOffsets(parts, transitionSec);
  const at = (t: number) => {
    const next = path.findIndex(([time]) => time >= t);
    if (next === 0) return path[0]![1];
    if (next < 0) return path.at(-1)![1];
    const [t0, c0] = path[next - 1]!;
    const [t1, c1] = path[next]!;
    return round(c0 + (c1 - c0) * ((t - t0) / Math.max(0.001, t1 - t0)));
  };
  return parts.flatMap((part, index) => {
    const from = Math.max(shot.start, part.startSec + (index > 0 ? transitionSec / 2 : 0));
    const to = Math.min(shot.end, part.endSec - (index < parts.length - 1 ? transitionSec / 2 : 0));
    if (to - from < 0.02) return [];
    const times = [from, ...path.map(([t]) => t).filter((t) => t > from + 0.001 && t < to - 0.001), to];
    return times.map((t) => [round(offsets[index]! + t - part.startSec), at(t)] as [number, number]);
  }).filter((point, index, all) => index === 0 || point[0] >= all[index - 1]![0])
    .map(([t, c], index, all) => (index > 0 && t === all[index - 1]![0] ? [round(t + 0.001), c] : [t, c]) as [number, number]);
}

/** Speaker close-ups (and their follow points) on the finished timeline. */
export function remapShots<T extends { start: number; end: number; path?: ReadonlyArray<readonly [number, number]> }>(
  shots: readonly T[], parts: readonly TimeRange[], transitionSec = 0,
): T[] {
  const out: T[] = [];
  for (const shot of shots) {
    const start = mapTime(shot.start, parts, transitionSec, 'next');
    const end = mapTime(shot.end, parts, transitionSec, 'previous');
    if (start === null || end === null || end - start < 0.3) continue;
    const path = shot.path && pathOverParts(shot.path, shot, parts, transitionSec);
    const { path: _dropped, ...rest } = shot;
    out.push({ ...rest, start, end, ...(path && path.length >= 2 ? { path } : {}) } as unknown as T);
  }
  return out;
}

const STOP_WORDS = new Set(('a an and are as at be but by for from has have he her his i if in into is it its just like me my no not of on or ' +
  'our so that the their them then there they this to too up us was we were what when which who will with you your yeah okay oh um uh really ' +
  'very going gonna get got know think thing things want right now here how all can did do does dont im thats theres been about would could ' +
  'should because some more most much also only even well where them these those than over after before still back make made said says').split(' '));

/** The words in a sentence that say what it is about (for matching or searching cutaway footage). */
export function keywordsOf(text: string): string[] {
  return [...new Set(text.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}\s'-]/gu, ' ').split(/\s+/)
    .map((word) => word.replace(/^['-]+|['-]+$/g, ''))
    .filter((word) => word.length >= 4 && !STOP_WORDS.has(word.replace(/'/g, '')) && !PORTUGUESE_STOP_WORDS.has(word)))];
}

export interface BrollMoment { atSec: number; durationSec: number; keywords: string[] }

/**
 * Up to `count` moments for cutaway shots: sentences of at least 2 s with something concrete to show,
 * not in the first 3 s (the hook stays on the speaker) or the last 2 s, at least 6 s apart. Each lasts up
 * to 3 s. Sentences whose keywords match `preferred` (the library's tags) win, then ones with more keywords.
 */
export function chooseBrollMoments(cues: readonly TimedSpeechCue[], durationSec: number, count: number, preferred: readonly string[] = []): BrollMoment[] {
  if (count <= 0) return [];
  const tags = new Set(preferred.map((tag) => tag.toLowerCase()));
  const candidates = cues
    .filter((cue) => cue.endSec - cue.startSec >= 2 && cue.startSec >= 3 && cue.endSec <= durationSec - 2)
    .map((cue) => {
      const keywords = keywordsOf(cue.text);
      const matches = keywords.filter((word) => tags.has(word)).length;
      return { cue, keywords, score: matches * 3 + Math.min(4, keywords.length) };
    })
    .filter((item) => item.keywords.length > 0)
    .sort((a, b) => b.score - a.score || a.cue.startSec - b.cue.startSec);
  const chosen: BrollMoment[] = [];
  for (const item of candidates) {
    if (chosen.length >= count) break;
    const atSec = round(item.cue.startSec + 0.3);
    if (chosen.some((moment) => Math.abs(moment.atSec - atSec) < 6)) continue;
    chosen.push({ atSec, durationSec: round(Math.min(3, item.cue.endSec - item.cue.startSec - 0.3)), keywords: item.keywords });
  }
  return chosen.sort((a, b) => a.atSec - b.atSec);
}

/** ASS text cannot contain braces, backslashes or line breaks from people's input. */
function assText(text: string) {
  return text.replace(/[{}\\]/g, '').replace(/\s+/g, ' ').trim();
}

export function assTime(sec: number) {
  const centis = Math.round(Math.max(0, sec) * 100);
  const h = Math.floor(centis / 360000);
  const m = Math.floor((centis % 360000) / 6000);
  const s = Math.floor((centis % 6000) / 100);
  const cs = centis % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

/** A number the speaker says, shown big on a card as it is said. */
export interface StatCard { text: string; atSec: number; durationSec: number }

/** Words that make a number worth a card when they follow it ("3 years", "70 percent", "10 million"). */
const STAT_UNITS = /^(percent|years?|months?|weeks?|days?|hours?|minutes?|seconds?|millions?|billions?|thousand|k|x|times|dollars?|pounds?|euros?|followers|subscribers|views|people|customers|clients|students|kg|kilos?|miles|steps|reps|anos?|m[eê]s|meses|semanas?|dias?|horas?|minutos?|segundos?|milh[ãa]o|milh[õo]es|bilh[ãa]o|bilh[õo]es|mil|vezes|reais|d[óo]lares|seguidores|inscritos|visualiza[çc][õo]es|pessoas|clientes|alunos|quilos?|km|passos)$/;
const STAT_SEC = 1.8;
const STAT_GAP_SEC = 4;
const STAT_MAX = 3;

/**
 * Numbers worth a stat card: money, percentages, numbers of two or more digits, or any number with a unit after it.
 * Small bare numbers ("2 people" counts, "one thing" does not) and a number said twice are left out. Cards start as
 * the number is said, last 1.8 s, sit at least 4 s apart, at most three per clip, and stay clear of `busy` (the hook
 * title, cutaways, stickers) and the last half second.
 */
export function chooseStatCards(cues: readonly TimedSpeechCue[], durationSec: number, busy: readonly { startSec: number; endSec: number }[] = []): StatCard[] {
  const words = cues.flatMap((cue) => timedWords(cue));
  const cards: StatCard[] = [];
  words.forEach((word, index) => {
    if (cards.length >= STAT_MAX || !/\d/.test(word.text)) return;
    // Brazilian reais, written "R$50" or "R$ 50": the sign is kept whole, never shown as a dollar.
    const reais = /^r\$/i.test(word.text.trim()) || /^r\$$/i.test(words[index - 1]?.text.trim() ?? '');
    const number = word.text.replace(/^[^\p{N}$£€]+/u, '').replace(/[^\p{N}\p{L}%+]+$/u, '');
    // Only a plain amount: digits with an optional currency sign, separators, %, a single k/m/b/x and a plus. Times
    // and durations written as one word ("10am", "10mins") are not.
    if (!/^[$£€]?\d[\d,.]*(%|[kmbx])?\+?$/i.test(number)) return;
    const next = words[index + 1]?.text.toLowerCase().replace(/[^\p{L}%]/gu, '') ?? '';
    const porCento = next === 'por' && words[index + 2]?.text.toLowerCase().replace(/[^\p{L}]/gu, '') === 'cento';
    const unit = /[%kmbx]$/i.test(number) ? '' : porCento ? 'percent' : STAT_UNITS.test(next) ? next : '';
    if (!reais && !/[$£€%,]/.test(number) && !/\d{2,}/.test(number) && !unit && !/\d[kmbx]$/i.test(number)) return;
    // A bare year ("back in 2019") is a date, not a stat.
    if (/^(19|20)\d{2}$/.test(number) && !unit && !reais) return;
    const amount = reais ? `R$${number.replace(/^\$/, '')}` : number;
    const text = assText(`${amount}${unit === 'percent' ? '%' : unit ? ` ${unit}` : ''}`).toUpperCase();
    // Longer than this would not fit across a 9:16 frame at the card's type size.
    if (text.length > 11) return;
    const atSec = Math.round(Math.max(0, word.startSec - 0.05) * 100) / 100;
    const endSec = Math.min(atSec + STAT_SEC, durationSec - 0.5);
    if (!text || endSec - atSec < 1 || cards.some((card) => card.text === text || Math.abs(card.atSec - atSec) < STAT_GAP_SEC)) return;
    if (busy.some((range) => range.startSec < endSec && atSec < range.endSec)) return;
    cards.push({ text, atSec, durationSec: Math.round((endSec - atSec) * 100) / 100 });
  });
  return cards;
}

/** The stat cards a style draws, clear of its own hook title; none unless the style asks for them. */
export function statCardsFor(templates: TemplateLook | undefined, cues: readonly TimedSpeechCue[] | null, durationSec: number,
  busy: readonly { startSec: number; endSec: number }[] = []): StatCard[] {
  if (!templates?.statCards || !cues) return [];
  const hook = templates.hookTitle ? [{ startSec: 0, endSec: templates.headline === 'STORY' ? 3.6 : 3 }] : [];
  return chooseStatCards(cues, durationSec, [...hook, ...busy]);
}

/** A rounded rectangle `w` by `h` as ASS drawing commands, for \\p1. */
function roundedRect(w: number, h: number, r: number) {
  return `m ${r} 0 l ${w - r} 0 b ${w} 0 ${w} 0 ${w} ${r} l ${w} ${h - r} b ${w} ${h} ${w} ${h} ${w - r} ${h} ` +
    `l ${r} ${h} b 0 ${h} 0 ${h} 0 ${h - r} l 0 ${r} b 0 0 0 0 ${r} 0`;
}

/** File name the renderer writes template graphics to, next to the captions file. */
export const TEMPLATE_ASS_FILE = 'templates.ass';

/**
 * Animated template graphics as their own ASS script, drawn above the captions: a hook title card over
 * the opening seconds, a lower third with the creator's name and a closing card. Returns null when the
 * style asks for none.
 */
export interface OverlayText {
  text: string;
  /** On the finished timeline. */
  startSec: number;
  endSec: number;
  /** Centre, in pixels of the clip's frame. */
  x: number;
  y: number;
  preset: 'PLAIN' | 'CARD' | 'LABEL';
  sizePx?: number | undefined;
}

/**
 * A clip title as a story headline: emoji, hashtags and trailing punctuation removed, at most eight words, split into
 * two balanced lines, upper case, with its key word marked; it never ends on a small common word. Null when nothing is left.
 */
export function storyHeadline(title: string): { lines: string[][]; star: { line: number; word: number } | null } | null {
  const words = assText(title)
    .replace(/#[\p{L}\p{N}_]+/gu, '')
    .replace(/[^\p{L}\p{N}'?!$%&\- ]/gu, '')
    .split(' ').map((w) => w.trim()).filter(Boolean).slice(0, 8);
  // A cut-off headline must not end on a small common word ("... company from").
  while (words.length > 1 && isStopWord(words.at(-1)!)) words.pop();
  words.forEach((w, i) => { words[i] = w.toUpperCase(); });
  if (!words.length) return null;
  const split = words.length <= 3 ? words.length : Math.ceil(words.length / 2);
  const lines = [words.slice(0, split), words.slice(split)].filter((line) => line.length);
  const at = starIndex(words);
  return { lines, star: at < 0 ? null : at < split ? { line: 0, word: at } : { line: 1, word: at - split } };
}

/** '#RRGGBB' as an ASS override colour. */
function overrideColour(hex: string) {
  const v = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.slice(1) : 'FFE600';
  return `&H${v.slice(4, 6)}${v.slice(2, 4)}${v.slice(0, 2)}&`.toUpperCase();
}

const TEXT_STYLE: Record<OverlayText['preset'], string> = { PLAIN: 'TextPlain', CARD: 'TextCard', LABEL: 'TextLabel' };

export function buildTemplateAss(
  templates: TemplateLook | undefined,
  input: {
    title: string; creatorName: string; durationSec: number; texts?: readonly OverlayText[] | undefined;
    /** The captions' highlight colour, used for the story headline's key word and stat card numbers. */
    highlightColor?: string | undefined;
    /** Numbers to show on cards (statCardsFor), and where the captions sit so the cards keep clear of them. */
    statCards?: readonly StatCard[] | undefined;
    /** Phrases that take the whole frame (chooseWordCards), when the style has word cards. */
    wordCards?: readonly WordCard[] | undefined;
    beats?: readonly StudioBeat[];
    speech?: readonly TimedSpeechCue[];
    seamCaptions?: boolean;
    sourceStory?: boolean;
    panels?: readonly import('./context-panels.js').ContextPanel[];
    sequence?: readonly import('./sequence.js').SequenceScene[];
    captionPosition?: 'TOP' | 'MIDDLE' | 'BOTTOM' | undefined;
  },
  frame: FrameSize = VERTICAL_FRAME,
): string | null {
  const midX = Math.round(frame.width / 2);
  const texts = (input.texts ?? []).filter((box) => assText(box.text) && box.endSec - box.startSec >= 0.1);
  const stats = input.statCards ?? [];
  const cards = templates?.wordCards ? input.wordCards ?? [] : [];
  const events = templates?.sequence && input.sequence?.length
    ? sequenceEvents(input.sequence, input.highlightColor ?? '#FFFFFF', { assTime, assText, roundedRect, overrideColour })
    : templates?.studio && frame.width === 1080 && frame.height === 1920 &&
    !texts.length && !stats.length && !templates.hookTitle && !templates.lowerThird && !templates.endCard &&
    input.captionPosition !== 'TOP'
    ? studioEvents(templates.studio, input, { assTime, assText, roundedRect, overrideColour }) : [];
  if (!events.length && (!templates || (!templates.hookTitle && !templates.lowerThird && !templates.endCard)) && !texts.length && !stats.length && !cards.length) return null;
  const duration = input.durationSec;
  // Free text boxes from the editor, centred where they were placed, fading in and out.
  for (const box of texts) {
    const size = box.sizePx ? `\\fs${Math.round(box.sizePx)}` : '';
    events.push(`Dialogue: 3,${assTime(box.startSec)},${assTime(Math.min(duration, box.endSec))},${TEXT_STYLE[box.preset]},,0,0,0,,` +
      `{\\an5\\pos(${Math.round(box.x)},${Math.round(box.y)})\\fad(120,120)${size}}${assText(box.text).slice(0, 120)}`);
  }
  const story = templates?.hookTitle && templates.headline === 'STORY' ? storyHeadline(input.title) : null;
  if (story) {
    // Two big lines pop in one after the other; the key word is in the highlight colour and a little larger.
    const end = Math.min(3.6, duration * 0.45);
    const lit = overrideColour(input.highlightColor ?? '#FFE600');
    const lineHeight = 104;
    const top = atHeight(230, frame);
    story.lines.forEach((line, row) => {
      const delay = row * 160;
      const body = line.map((word, index) => story.star?.line === row && story.star.word === index
        ? `{\\c${lit}\\fscx112\\fscy112}${word}{\\c&HFFFFFF&\\fscx100\\fscy100}` : word).join(' ');
      events.push(`Dialogue: 2,${assTime(0.1)},${assTime(end)},TemplateHeadline,,0,0,0,,{\\an8\\pos(${midX},${top + row * lineHeight})\\fad(0,250)\\alpha&HFF&\\fscx70\\fscy70\\t(${delay},${delay + 1},\\alpha&H00&)\\t(${delay},${delay + 200},\\fscx100\\fscy100)}${body}`);
    });
  } else if (templates?.hookTitle && assText(input.title)) {
    const end = Math.min(3, duration * 0.4);
    // Pops in from 80 % to full size, fades out.
    events.push(`Dialogue: 2,${assTime(0.15)},${assTime(end)},TemplateCard,,0,0,0,,{\\an8\\pos(${midX},${atHeight(260, frame)})\\fad(150,250)\\fscx80\\fscy80\\t(0,220,\\fscx100\\fscy100)}${assText(input.title).slice(0, 70)}`);
  }
  if (templates?.lowerThird && assText(input.creatorName) && duration > 5) {
    // Slides in from the left edge, holds, fades out.
    events.push(`Dialogue: 2,${assTime(1)},${assTime(Math.min(5, duration - 1))},TemplateLower,,0,0,0,,{\\an1\\move(-600,${atHeight(1380, frame)},60,${atHeight(1380, frame)},0,350)\\fad(0,300)}${assText(input.creatorName).slice(0, 40)}`);
  }
  // Stat cards: a dark rounded card pops in with the number in the highlight colour, above the speaker's head (below
  // captions that sit at the top).
  const statY = atHeight(input.captionPosition === 'TOP' ? 1150 : 420, frame);
  const statColour = overrideColour(input.highlightColor ?? '#FFE600');
  for (const card of stats) {
    const w = Math.min(frame.width - 60, Math.max(300, Math.round(card.text.length * 80 + 120)));
    const h = 190;
    const from = assTime(card.atSec);
    const to = assTime(Math.min(duration, card.atSec + card.durationSec));
    const pop = '\\fscx80\\fscy80\\t(0,160,\\fscx106\\fscy106)\\t(160,260,\\fscx100\\fscy100)\\fad(60,220)';
    events.push(`Dialogue: 2,${from},${to},TemplateStatBox,,0,0,0,,{\\an5\\pos(${midX},${statY})${pop}\\p1}${roundedRect(w, h, 36)}{\\p0}`);
    events.push(`Dialogue: 3,${from},${to},TemplateStat,,0,0,0,,{\\an5\\pos(${midX},${statY})${pop}\\c${statColour}}${card.text}`);
  }
  if (templates?.wordCards && cards.length) {
    events.push(...wordCardEvents(cards, templates.wordCards, { highlightColor: input.highlightColor ?? '#FFE600', style: 'WordCard', time: assTime }, frame));
  }
  if (templates?.endCard && assText(templates.endCard) && duration > 6) {
    events.push(`Dialogue: 2,${assTime(duration - 2.2)},${assTime(duration)},TemplateEnd,,0,0,0,,{\\an5\\pos(${midX},${Math.round(frame.height / 2)})\\fad(250,0)\\fscx70\\fscy70\\t(0,300,\\fscx100\\fscy100)}${assText(templates.endCard).slice(0, 60)}`);
  }
  if (!events.length) return null;
  return withScriptFonts([
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${frame.width}`, `PlayResY: ${frame.height}`, 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: TemplateCard,DejaVu Sans,64,&H00FFFFFF,&H00FFFFFF,&H00000000,&HB4000000,-1,0,0,0,100,100,0,0,3,18,0,8,80,80,0,1',
    'Style: TemplateHeadline,DejaVu Sans,92,&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,100,100,-1,0,1,7,4,8,60,60,0,1',
    'Style: TemplateLower,DejaVu Sans,44,&H00111111,&H00111111,&H00FFFFFF,&H0000D4FF,-1,0,0,0,100,100,0,0,3,14,0,1,60,60,0,1',
    'Style: TemplateEnd,DejaVu Sans,78,&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,3,24,0,5,80,80,0,1',
    'Style: TemplateStatBox,DejaVu Sans,20,&H33141414,&H33141414,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1',
    'Style: TemplateStat,DejaVu Sans,118,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,-2,0,1,0,0,5,0,0,0,1',
    'Style: WordCard,Noto Sans,80,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1',
    'Style: TextPlain,DejaVu Sans,64,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,6,2,5,40,40,0,1',
    'Style: TextCard,DejaVu Sans,58,&H00FFFFFF,&H00FFFFFF,&H00000000,&HB4000000,-1,0,0,0,100,100,0,0,3,16,0,5,40,40,0,1',
    'Style: TextLabel,DejaVu Sans,52,&H00111111,&H00111111,&H00FFFFFF,&H00FFFFFF,-1,0,0,0,100,100,0,0,3,14,0,5,40,40,0,1',
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events, '',
  ].join('\n'));
}
