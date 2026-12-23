import type { TimedSpeechCue, TimedWord } from '@clip-network/clip-engine';

/**
 * Platform captions carry the better words, a local recognizer the better times. A creator's uploaded captions (and
 * YouTube's own automatic ones) are written by a person or a far larger model than the small whisper model a worker
 * runs, which mishears speech over music ("I'm here in a hospital" heard as "When here in a hospital"). Refining a
 * moment used to replace the caption words with the recognizer's. Here the recognizer only times the caption words:
 * its words are aligned to the caption words, and each caption word takes the time of the word it lines up with.
 * No word is invented or rewritten; a caption word with no partner is placed between its timed neighbours.
 */

/** Lower case letters and digits only, so "I'm" and "im", "Hawaii!" and "hawaii" match. */
function normal(word: string) {
  // Latin accents drop ("café" and "cafe" match); other scripts keep their marks, which tell Hindi के from की.
  const latinFolded = word.toLowerCase().normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize('NFC');
  return latinFolded.replace(/[^\p{L}\p{M}\p{N}]/gu, '');
}

/** The words of a line, with the punctuation kept on them (the captions show it). */
function wordsOf(text: string) {
  return text.split(/\s+/).filter((word) => normal(word) !== '');
}

/** Recognizer words on one clock: the cue's own word times, or its span split evenly when it has none. */
function timedWordsOf(cues: readonly TimedSpeechCue[]): TimedWord[] {
  return cues.flatMap((cue) => {
    if (cue.words?.length) return cue.words.filter((word) => normal(word.text) !== '');
    const words = wordsOf(cue.text);
    const step = (cue.endSec - cue.startSec) / Math.max(1, words.length);
    return words.map((text, i) => ({ text, startSec: cue.startSec + i * step, endSec: cue.startSec + (i + 1) * step }));
  });
}

/**
 * Styled caption tracks repeat a line (one cue per colour layer) or roll it ("…nearest to them. By", then "…nearest
 * to them."). Lines that overlap in time where one's words contain the other's become one line, the longer. Pure.
 */
export function withoutRepeatedLines(lines: readonly TimedSpeechCue[]): TimedSpeechCue[] {
  const kept: TimedSpeechCue[] = [];
  // Whole words only: " in " is not inside " thinking ".
  const key = (cue: TimedSpeechCue) => ` ${wordsOf(cue.text).map(normal).join(' ')} `;
  for (const line of lines) {
    const previous = kept.at(-1);
    if (previous && line.startSec < previous.endSec) {
      const a = key(previous);
      const b = key(line);
      if (a.includes(b)) continue;
      if (b.includes(a)) { kept[kept.length - 1] = line; continue; }
    }
    kept.push(line);
  }
  return kept;
}

const MATCH = 2;
const MISMATCH = -1;
const GAP = -1;

/**
 * For each caption word, the index of the recognizer word it lines up with (equal or substituted), or -1. Global
 * alignment (Needleman-Wunsch) over normalised words. Pure.
 */
export function alignWords(caption: readonly string[], heard: readonly string[]): number[] {
  const n = caption.length;
  const m = heard.length;
  const a = caption.map(normal);
  const b = heard.map(normal);
  const score: Int32Array[] = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = 1; i <= n; i++) score[i]![0] = i * GAP;
  for (let j = 1; j <= m; j++) score[0]![j] = j * GAP;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const diagonal = score[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? MATCH : MISMATCH);
      score[i]![j] = Math.max(diagonal, score[i - 1]![j]! + GAP, score[i]![j - 1]! + GAP);
    }
  }
  const partner = new Array<number>(n).fill(-1);
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    const here = score[i]![j]!;
    if (here === score[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? MATCH : MISMATCH)) { partner[i - 1] = j - 1; i--; j--; }
    else if (here === score[i - 1]![j]! + GAP) i--;
    else j--;
  }
  return partner;
}

/** Share of caption words that the recognizer heard as the same word: how far the two agree. Pure. */
export function agreement(caption: readonly string[], heard: readonly string[], partner: readonly number[]) {
  if (!caption.length) return 0;
  const same = partner.filter((j, i) => j >= 0 && normal(caption[i]!) === normal(heard[j]!)).length;
  return same / caption.length;
}

/** Shorter than this, a word cannot be shown and the captions would leave it out. */
const MIN_WORD_SEC = 0.08;

/**
 * A caption word the recognizer missed between two words it heard back to back ("need you to [start] getting") has no
 * time of its own: it shares the span of its neighbours, so it is still written. Changes `times` in place.
 */
function shareTooShort(times: { startSec: number; endSec: number }[]) {
  const length = (from: number, to: number) => times[to]!.endSec - times[from]!.startSec;
  for (let i = 0; i < times.length; i++) {
    if (length(i, i) >= MIN_WORD_SEC) continue;
    let from = i;
    let to = i;
    // Widen over the nearest words until everyone in the span has room.
    while (length(from, to) < (to - from + 1) * MIN_WORD_SEC && (from > 0 || to < times.length - 1) && to - from < 8) {
      const before = from > 0 ? times[from]!.startSec - times[from - 1]!.endSec : Infinity;
      const after = to < times.length - 1 ? times[to + 1]!.startSec - times[to]!.endSec : Infinity;
      if (before <= after) from--; else to++;
    }
    const start = times[from]!.startSec;
    const step = length(from, to) / (to - from + 1);
    for (let x = from; x <= to; x++) times[x] = { startSec: start + (x - from) * step, endSec: start + (x - from + 1) * step };
    i = to;
  }
}

/** Below this share of agreeing words the two transcripts are not of the same speech (a wrong track, a dub). */
export const MIN_AGREEMENT = 0.5;

/**
 * The caption lines inside [fromSec, toSec], each word timed by the recognizer's words over the same audio. Null
 * when there are no caption lines there or the two transcripts disagree too much to trust either's timing (the
 * caller then keeps the recognizer's own words). Cue edges follow their first and last word. Pure.
 */
export function timeCaptionWords(captions: readonly TimedSpeechCue[], heardCues: readonly TimedSpeechCue[],
  fromSec: number, toSec: number): TimedSpeechCue[] | null {
  const lines = withoutRepeatedLines(captions.filter((cue) => cue.endSec > fromSec && cue.startSec < toSec));
  const heard = timedWordsOf(heardCues);
  if (!lines.length || !heard.length) return null;
  const caption = lines.flatMap((cue) => wordsOf(cue.text).map((text) => ({ text, cue })));
  const partner = alignWords(caption.map((word) => word.text), heard.map((word) => word.text));
  if (agreement(caption.map((word) => word.text), heard.map((word) => word.text), partner) < MIN_AGREEMENT) return null;

  // Times of partnered words; the rest are spread evenly between the timed words around them.
  const times: ({ startSec: number; endSec: number } | null)[] = partner.map((j) => (j >= 0 ? { startSec: heard[j]!.startSec, endSec: heard[j]!.endSec } : null));
  for (let i = 0; i < times.length; i++) {
    if (times[i]) continue;
    let k = i;
    while (k < times.length && !times[k]) k++;
    const before = times[i - 1]?.endSec ?? caption[i]!.cue.startSec;
    const after = times[k]?.startSec ?? Math.max(before, caption[k - 1]!.cue.endSec);
    const step = Math.max(0, after - before) / (k - i);
    for (let x = i; x < k; x++) times[x] = { startSec: before + (x - i) * step, endSec: before + (x - i + 1) * step };
    i = k - 1;
  }
  // Times never run backwards (an alignment can cross a little at a substitution).
  for (let i = 1; i < times.length; i++) {
    const previous = times[i - 1]!;
    const time = times[i]!;
    if (time.startSec < previous.endSec) times[i] = { startSec: previous.endSec, endSec: Math.max(previous.endSec, time.endSec) };
  }

  shareTooShort(times as { startSec: number; endSec: number }[]);

  let at = 0;
  return lines.map((cue) => {
    const words = wordsOf(cue.text).map((text) => ({ text, ...times[at++]! }));
    // A trailing speaker mark belongs to the next line's voice, not this one ("Ellen. -").
    const text = cue.text.replace(/\s+(?:[-\u2013\u2014]+|>{2,})\s*$/, '');
    return { ...cue, text, startSec: words[0]?.startSec ?? cue.startSec, endSec: words.at(-1)?.endSec ?? cue.endSec, words };
  }).filter((cue) => cue.words.length > 0);
}
