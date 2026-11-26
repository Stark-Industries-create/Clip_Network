import { SENTENCE_END, type TimedSpeechCue } from '@clip-network/clip-engine';
import type { SelectedHighlight } from './source-automation.js';

/**
 * Keeping a clip understandable on its own: a moment must open with its setup and close on its payoff.
 * Works on any transcript (captions or whisper), with or without a ranking model.
 */

/** Openings that lean on what came before: connectives and pronouns pointing back. */
const DEPENDENT_OPENER = /^(?:and|but|so|because|'?cause|which|then|also|or|plus|anyway|otherwise|instead|that'?s why|that is why|that'?s what|that'?s the|this is why|it|it'?s|he|he'?s|she|she'?s|they|they'?re|them|him|her|those|these|yeah|yes|no|exactly|right|same|true)\b/i;
/** Short reactions worth keeping after the payoff. */
const REACTION = /\b(?:ha(?:ha)+|lol|lmao|oh my god|omg|no way|what\??|wow|bro|dude|let'?s go|yes+|no+|holy|insane|crazy)\b/i;
const QUESTION = /\?["')\]]?$/;
/** A pause this long breaks the thread: context is not pulled across it. */
const THREAD_GAP_SEC = 1.5;
/** At most this much earlier speech is added for context. */
const MAX_SETUP_SEC = 20;
/** At most this much later speech is added to finish a sentence or answer a question. */
const MAX_PAYOFF_SEC = 12;

const opening = (text: string) => text.trim().replace(/^[^\p{L}\p{N}']+/u, '');

export function opensDependent(text: string) {
  return DEPENDENT_OPENER.test(opening(text));
}

/** Index of the first and last cue inside [startSec, endSec], or null when no speech is inside. */
function cueRange(cues: readonly TimedSpeechCue[], startSec: number, endSec: number) {
  let first = -1;
  let last = -1;
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i]!;
    if (cue.endSec <= startSec + 0.05 || cue.startSec >= endSec - 0.05) continue;
    if (first < 0) first = i;
    last = i;
  }
  return first < 0 ? null : { first, last };
}

/** Where the sentence holding cue `i` begins, without crossing a long pause. */
function sentenceStart(cues: readonly TimedSpeechCue[], i: number) {
  let j = i;
  while (j > 0 && !SENTENCE_END.test(cues[j - 1]!.text.trim()) && cues[j]!.startSec - cues[j - 1]!.endSec < THREAD_GAP_SEC) j--;
  return j;
}

export interface ContextLimits {
  /** Longest the clip may become. */
  maxSec: number;
  /** Neighbouring clips: the edges never move into them. */
  notBefore?: number | undefined;
  notAfter?: number | undefined;
}

/**
 * Move a moment's edges so it can be watched on its own: back to the setup when it opens mid-thought or on
 * an answer whose question was cut, forward to the end of the sentence, through the answer when it ends on
 * a question, and over a short reaction right after. Never longer than `maxSec`, never into a neighbour,
 * never across a long pause. The moment itself stays.
 */
export function extendForContext(highlight: SelectedHighlight, cues: readonly TimedSpeechCue[], durationSec: number,
  limits: ContextLimits): SelectedHighlight {
  const range = cueRange(cues, highlight.startSec, highlight.endSec);
  if (!range) return highlight;
  const notBefore = Math.max(0, limits.notBefore ?? 0);
  const notAfter = Math.min(durationSec, limits.notAfter ?? durationSec);
  let { first, last } = range;
  const fits = (from: number, to: number) => cues[to]!.endSec - cues[from]!.startSec <= limits.maxSec &&
    cues[from]!.startSec >= notBefore && cues[to]!.endSec <= notAfter;

  // The setup: up to three steps back, each a whole earlier sentence spoken without a long pause.
  for (let step = 0; step < 3 && first > 0; step++) {
    const previous = cues[first - 1]!;
    const joined = cues[first]!.startSec - previous.endSec < THREAD_GAP_SEC;
    const needsSetup = opensDependent(cues[first]!.text) || QUESTION.test(previous.text.trim()) ||
      !SENTENCE_END.test(previous.text.trim());
    if (!joined || !needsSetup) break;
    const from = sentenceStart(cues, first - 1);
    if (highlight.startSec - cues[from]!.startSec > MAX_SETUP_SEC || !fits(from, last)) break;
    first = from;
  }

  // The payoff: finish the sentence, then the answer to a closing question, then a short reaction.
  const canAdd = (to: number) => to < cues.length && cues[to]!.startSec - cues[to - 1]!.endSec < THREAD_GAP_SEC &&
    cues[to]!.endSec - highlight.endSec <= MAX_PAYOFF_SEC && fits(first, to);
  while (!SENTENCE_END.test(cues[last]!.text.trim()) && canAdd(last + 1)) last++;
  if (QUESTION.test(cues[last]!.text.trim())) {
    let to = last;
    while (canAdd(to + 1)) {
      to++;
      if (SENTENCE_END.test(cues[to]!.text.trim()) && !QUESTION.test(cues[to]!.text.trim())) break;
    }
    if (to > last && SENTENCE_END.test(cues[to]!.text.trim()) && !QUESTION.test(cues[to]!.text.trim())) last = to;
  }
  const next = cues[last + 1];
  if (next && next.startSec - cues[last]!.endSec < 1.2 && (next.text.trim().match(/\S+/g) ?? []).length <= 4 &&
    REACTION.test(next.text) && canAdd(last + 1)) last++;

  if (first === range.first && last === range.last) return highlight;
  const startSec = Math.min(highlight.startSec, cues[first]!.startSec);
  const endSec = Math.max(highlight.endSec, cues[last]!.endSec);
  const inside = cues.slice(first, last + 1);
  return {
    ...highlight, startSec, endSec,
    transcript: inside.map((cue) => cue.text.trim()).join(' '),
    cues: inside.map((cue) => ({ ...cue, startSec: cue.startSec - startSec, endSec: cue.endSec - startSec })),
  };
}

/**
 * How well a cut stands on its own (0-100) and why, from its edges: does it open with its setup and close
 * on a finished thought? Null when no speech is inside (pure gameplay): there is nothing to judge.
 */
export function flowCheck(cues: readonly TimedSpeechCue[], startSec: number, endSec: number): { score: number; reason: string } | null {
  const range = cueRange(cues, startSec, endSec);
  if (!range) return null;
  const firstCue = cues[range.first]!;
  const lastCue = cues[range.last]!;
  const before = cues[range.first - 1];
  const after = cues[range.last + 1];
  const problems: [number, string][] = [];
  const word = opening(firstCue.text).match(/^[\p{L}']+/u)?.[0];
  if (before && QUESTION.test(before.text.trim()) && firstCue.startSec - before.endSec < 2) {
    problems.push([35, 'It opens on an answer whose question is cut off.']);
  } else if (opensDependent(firstCue.text) && before && firstCue.startSec - before.endSec < THREAD_GAP_SEC) {
    problems.push([35, `It opens mid-thought ("${word ? word.charAt(0).toUpperCase() + word.slice(1) : 'So'}…"), leaning on what came before.`]);
  }
  if (!SENTENCE_END.test(lastCue.text.trim()) && after && after.startSec - lastCue.endSec < 1) {
    problems.push([30, 'It ends in the middle of a sentence.']);
  } else if (QUESTION.test(lastCue.text.trim()) && after && after.startSec - lastCue.endSec < 2) {
    problems.push([25, 'It ends on a question that is answered after the cut.']);
  }
  const score = Math.max(0, 100 - problems.reduce((sum, [penalty]) => sum + penalty, 0));
  return { score, reason: problems.length ? problems.map(([, text]) => text).join(' ') : 'It opens with its own setup and ends on a finished thought.' };
}

/**
 * Add the flow check to a moment: the "makes sense alone" score (averaged with the model's own view when it
 * gave one), the reason, and a rank lowered for cuts that do not stand alone.
 */
export function withFlow(highlight: SelectedHighlight, cues: readonly TimedSpeechCue[]): SelectedHighlight {
  const flow = flowCheck(cues, highlight.startSec, highlight.endSec);
  if (!flow) return highlight;
  // Checking again (after the edges moved) replaces the earlier check instead of adding to it.
  const previous = highlight.flow;
  const model = previous ? previous.model : highlight.scores?.context;
  const context = model === undefined ? flow.score : Math.round((model + flow.score) / 2);
  const penalty = (100 - flow.score) / 5;
  return {
    ...highlight,
    rank: highlight.rank + (previous?.penalty ?? 0) - penalty,
    scores: { ...highlight.scores, context },
    flow: { score: flow.score, penalty, ...(model !== undefined ? { model } : {}) },
    reasons: { ...highlight.reasons, flowCheck: flow.reason },
  };
}

/** Bait the campaign clickbait rule would also catch, plus shouting and links. */
const BAIT = /\b(you won'?t believe|shocking|gone wrong|must see|watch till the end|\(?not clickbait\)?)\b|!{2,}|https?:\/\//i;

/** A model-written title when it is a usable one: a plain sentence of 8-60 characters without bait. */
export function usableModelTitle(title: string | undefined) {
  const text = title?.replace(/\s+/g, ' ').trim().replace(/^["'“]+|["'”]+$/g, '');
  if (!text || text.length < 8 || text.length > 60 || BAIT.test(text)) return undefined;
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (letters.length >= 8 && letters === letters.toUpperCase()) return undefined;
  return text.replace(/\.$/, '');
}

/**
 * Drop moments that repeat another: overlapping by more than 40 % of the shorter one, or saying mostly the
 * same words (more than 70 % shared). The earlier entry wins, so pass the list best first.
 */
export function dropNearDuplicates<T extends { startSec: number; endSec: number; transcript: string }>(ranked: readonly T[]): T[] {
  const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []);
  const kept: { item: T; words: Set<string> }[] = [];
  for (const item of ranked) {
    const own = words(item.transcript);
    const repeats = kept.some(({ item: other, words: theirs }) => {
      const overlap = Math.min(item.endSec, other.endSec) - Math.max(item.startSec, other.startSec);
      const shorter = Math.min(item.endSec - item.startSec, other.endSec - other.startSec);
      if (overlap > 0.4 * shorter) return true;
      if (!own.size || !theirs.size) return false;
      const shared = [...own].filter((w) => theirs.has(w)).length;
      return shared / Math.min(own.size, theirs.size) > 0.7 && Math.min(own.size, theirs.size) >= 8;
    });
    if (!repeats) kept.push({ item, words: own });
  }
  return kept.map(({ item }) => item);
}
