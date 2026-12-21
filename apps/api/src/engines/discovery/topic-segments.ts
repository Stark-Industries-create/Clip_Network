import { PORTUGUESE_STOP_WORDS } from '@clip-network/shared';
import type { TimedSpeechCue } from '@clip-network/clip-engine';

/**
 * Topic segments of a long recording (docs/HIGHLIGHT_DISCOVERY_PLAN.md, D2), by lexical cohesion in the
 * style of TextTiling: the transcript is cut into small blocks of words, the vocabulary on either side of
 * every block gap is compared, and gaps where the similarity dips deeply become topic boundaries. Long
 * silences are boundaries too. Cheap (no model) and language-agnostic enough for Hindi and Nepali, since
 * words are matched as Unicode letter runs.
 */

export interface TopicSegment {
  startSec: number;
  endSec: number;
  /** Index of the first and last cue of the segment. */
  firstCue: number;
  lastCue: number;
}

export interface SegmentOptions {
  /** Words per block. */
  blockWords?: number;
  /** Blocks compared on each side of a gap. */
  windowBlocks?: number;
  /** Segments shorter than this are merged into a neighbour. */
  minSegmentSec?: number;
  /** A silence this long always starts a new segment. */
  pauseBoundarySec?: number;
}

const STOPWORDS = new Set(('the and that this with have from they them then than were will what when your just like know yeah okay really '
  + 'about there their would could should because which been being into some more very also only even over here thing things '
  + 'gonna want going think said says right well dont didnt thats youre theyre cant wont isnt arent').split(' '));

/** Content words of a text: letter runs of 3+ characters, lowercased, without common filler. */
export function contentWords(text: string): string[] {
  return (text.toLowerCase().replace(/[’']/g, '').match(/[\p{L}\p{M}]{3,}/gu) ?? []).filter((w) => !STOPWORDS.has(w) && !PORTUGUESE_STOP_WORDS.has(w));
}

function counts(words: readonly string[]) {
  const map = new Map<string, number>();
  for (const w of words) map.set(w, (map.get(w) ?? 0) + 1);
  return map;
}

function cosine(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>) {
  let dot = 0, na = 0, nb = 0;
  for (const [w, x] of a) { na += x * x; const y = b.get(w); if (y) dot += x * y; }
  for (const y of b.values()) nb += y * y;
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export function topicSegments(cues: readonly TimedSpeechCue[], options: SegmentOptions = {}): TopicSegment[] {
  if (!cues.length) return [];
  const blockWords = options.blockWords ?? 40;
  const windowBlocks = options.windowBlocks ?? 3;
  const minSegmentSec = options.minSegmentSec ?? 60;
  const pauseBoundarySec = options.pauseBoundarySec ?? 8;

  // Blocks of whole cues holding about blockWords words each.
  const blocks: { firstCue: number; lastCue: number; words: string[] }[] = [];
  let current: { firstCue: number; lastCue: number; words: string[] } | null = null;
  cues.forEach((cue, i) => {
    current ??= { firstCue: i, lastCue: i, words: [] };
    current.lastCue = i;
    current.words.push(...contentWords(cue.text));
    if (current.words.length >= blockWords) { blocks.push(current); current = null; }
  });
  if (current) blocks.push(current);

  const boundaries = new Set<number>(); // cue indexes that start a new segment
  // Lexical boundaries: depth of the similarity valley at each block gap.
  if (blocks.length > 2 * windowBlocks) {
    const gaps: number[] = [];
    for (let g = 1; g < blocks.length; g++) {
      const left = counts(blocks.slice(Math.max(0, g - windowBlocks), g).flatMap((b) => b.words));
      const right = counts(blocks.slice(g, g + windowBlocks).flatMap((b) => b.words));
      gaps.push(cosine(left, right));
    }
    const depths = gaps.map((s, i) => {
      let leftPeak = s, rightPeak = s;
      for (let j = i - 1; j >= 0 && gaps[j]! >= leftPeak; j--) leftPeak = gaps[j]!;
      for (let j = i + 1; j < gaps.length && gaps[j]! >= rightPeak; j++) rightPeak = gaps[j]!;
      return (leftPeak - s) + (rightPeak - s);
    });
    const mean = depths.reduce((s, d) => s + d, 0) / depths.length;
    const sd = Math.sqrt(depths.reduce((s, d) => s + (d - mean) ** 2, 0) / depths.length);
    // Hearst's cutoff: deeper than the mean minus half a standard deviation, and only local maxima.
    depths.forEach((d, i) => {
      const isPeak = (i === 0 || d >= depths[i - 1]!) && (i === depths.length - 1 || d >= depths[i + 1]!);
      if (d > 0 && isPeak && d > mean - sd / 2) boundaries.add(blocks[i + 1]!.firstCue);
    });
  }
  // Long silences.
  for (let i = 1; i < cues.length; i++) if (cues[i]!.startSec - cues[i - 1]!.endSec >= pauseBoundarySec) boundaries.add(i);

  const starts = [0, ...[...boundaries].filter((i) => i > 0).sort((a, b) => a - b)];
  let segments: TopicSegment[] = starts.map((first, k) => {
    const last = (starts[k + 1] ?? cues.length) - 1;
    return { firstCue: first, lastCue: last, startSec: cues[first]!.startSec, endSec: cues[last]!.endSec };
  });
  // Merge segments that are too short into the previous one (or the next, for the first).
  let merged = true;
  while (merged && segments.length > 1) {
    merged = false;
    const i = segments.findIndex((s) => s.endSec - s.startSec < minSegmentSec);
    if (i < 0) break;
    const into = i === 0 ? 1 : i - 1;
    const a = segments[Math.min(i, into)]!;
    const b = segments[Math.max(i, into)]!;
    segments = [...segments.slice(0, Math.min(i, into)), { firstCue: a.firstCue, lastCue: b.lastCue, startSec: a.startSec, endSec: b.endSec }, ...segments.slice(Math.max(i, into) + 1)];
    merged = true;
  }
  return segments;
}

export interface Chapter {
  startSec: number;
  endSec: number;
  /** The chapter's first sentence as spoken, never a made-up summary; cut at a word near 90 characters. */
  opening: string;
  /** Clips that start inside this chapter. */
  clips: number;
}

/**
 * First full sentence of a chapter's speech, at most about 90 characters, cut at a word. A boundary can fall inside
 * a sentence ("day. Then we…"): a lowercase leftover before the first sentence end is skipped when a sentence
 * follows, and a sentence of one or two words takes the next one with it.
 */
function openingLine(cues: readonly TimedSpeechCue[]) {
  const text = cues.map((cue) => cue.text.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ');
  const sentences = (text.match(/[^.!?।॥]+(?:[.!?।॥]+["')\]]?|$)/gu) ?? []).map((part) => part.trim()).filter(Boolean);
  if (sentences.length > 1 && /^\p{Ll}/u.test(sentences[0]!)) sentences.shift();
  const words = (line: string) => line.split(' ').length;
  let sentence = sentences[0] ?? text;
  for (let i = 1; i < sentences.length && words(sentence) < 3; i++) sentence = `${sentence} ${sentences[i]}`;
  if (sentence.length <= 90) return sentence;
  const cut = sentence.slice(0, 90);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 40)).trim()}…`;
}

/**
 * A recording's chapters for people: its topic segments (topicSegments), each named by its own opening sentence and
 * counted against the clips made from it, so a long recording shows what it covers and which parts have no clip.
 * Pure.
 */
export function chapterList(cues: readonly TimedSpeechCue[], clipStarts: readonly number[], options: SegmentOptions = {}): Chapter[] {
  return topicSegments(cues, options).map((segment) => ({
    startSec: segment.startSec,
    endSec: segment.endSec,
    opening: openingLine(cues.slice(segment.firstCue, segment.lastCue + 1)),
    clips: clipStarts.filter((at) => at >= segment.startSec && at < segment.endSec).length,
  }));
}
