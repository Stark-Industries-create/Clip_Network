import { SENTENCE_END, type TimedSpeechCue } from '@clip-network/clip-engine';
import { hookStrength, opensDependent } from '../editing/clip-context.js';
import { contentWords, type TopicSegment } from './topic-segments.js';

/**
 * Candidate moments for the discovery cascade (docs/HIGHLIGHT_DISCOVERY_PLAN.md, D2-D3). Recall is the
 * point here: many cheap, sentence-aligned windows inside every topic segment, plus windows built around
 * every reaction signal (loud audio, laughter, chat bursts, most-replayed peaks) that reach back to the
 * setup. A quiet moment is never dropped for being quiet; signals only add to its prior. The shortlist
 * then keeps the best and most diverse with maximal marginal relevance over TF-IDF vectors.
 */

export interface SignalMarkers {
  loud?: readonly number[] | undefined;
  replayed?: readonly number[] | undefined;
  /** Laughter, applause, cheering (audio-events.ts audioEventPeaks). */
  reactions?: readonly number[] | undefined;
  /** Chat bursts against the channel's own baseline. */
  chat?: readonly number[] | undefined;
  /** Moments viewers clipped on the platform (twitch-clips.ts): human picks, so they weigh most. */
  clipped?: readonly number[] | undefined;
}

export interface LengthBand {
  minSec: number;
  targetSec: number;
  maxSec: number;
}

export interface Candidate {
  startSec: number;
  endSec: number;
  firstCue: number;
  lastCue: number;
  /** Topic segment it sits in. */
  segment: number;
  text: string;
  /** What proposed it: SENTENCES, LOUD, REPLAYED, REACTION, CHAT, CLIPPED. */
  source: string;
  /** Signal hits inside the window (plus a short reaction tail). */
  signals: { loud: number; replayed: number; reactions: number; chat: number; clipped?: number };
  /** Cheap 0-1 estimate used before any model sees it. */
  prior: number;
}

const PAYOFF = /\b(because|finally|turns out|instead|realized|realised|the reason|that's why|which is why|so that's|never again|the answer)\b|[!?]|\b(?:porque|finalmente|acabou que|em vez disso|percebi|o motivo|por isso|nunca mais|a resposta)(?![a-zà-ÿ])/i;
/** Intros, thank-yous, sign-offs and sponsor reads, in English and Portuguese. */
export const BOILERPLATE = /\b(subscribe|like and share|thanks? (so much )?for (watching|joining)|welcome (back|to)|see you (next|soon)|stay tuned|link in (the )?(bio|description)|sponsor)|\b(?:se inscreve|se inscreva|inscreva-se|deixa (?:o )?(?:seu )?like|ativa(?:r)? o sininho|obrigad[oa] por assistir|bem-vindos? (?:de volta|ao)|até o próximo|link na (?:bio|descrição)|patrocin)/i;

/** Sentences as cue ranges: a sentence ends at end punctuation or a pause of 0.7 s or more. */
export function sentenceRanges(cues: readonly TimedSpeechCue[]): [number, number][] {
  const ranges: [number, number][] = [];
  let start = 0;
  cues.forEach((cue, i) => {
    const next = cues[i + 1];
    if (!next || SENTENCE_END.test(cue.text.trim()) || next.startSec - cue.endSec >= 0.7) {
      ranges.push([start, i]);
      start = i + 1;
    }
  });
  return ranges;
}

const textOf = (cues: readonly TimedSpeechCue[], first: number, last: number) =>
  cues.slice(first, last + 1).map((c) => c.text.trim()).join(' ');

function countIn(times: readonly number[] | undefined, startSec: number, endSec: number) {
  return (times ?? []).filter((t) => t >= startSec && t <= endSec).length;
}

/** The cheap prior: talk density, a payoff, a question that gets answered, reactions; minus filler and dependent openings. */
export function priorScore(text: string, durationSec: number, signals: Candidate['signals'], band: LengthBand): number {
  const words = text.split(/\s+/).filter(Boolean).length;
  const wps = durationSec > 0 ? words / durationSec : 0;
  let score = 0.3;
  score += Math.min(0.15, Math.max(0, (wps - 1) * 0.1));
  if (PAYOFF.test(text)) score += 0.15;
  if (/\?/.test(text) && !/\?\s*$/.test(text.trim())) score += 0.1;
  score += Math.min(0.25, 0.12 * signals.reactions + 0.1 * signals.replayed + 0.1 * signals.chat + 0.05 * signals.loud);
  // Viewer clips are people's own picks, on top of the machine signals (their cap does not hold them back).
  score += Math.min(0.2, 0.15 * (signals.clipped ?? 0));
  if (BOILERPLATE.test(text)) score -= 0.25;
  if (opensDependent(text)) score -= 0.1;
  // The first seconds: a question, a stake or a number in the opening line; throat-clearing costs.
  score += 0.1 * hookStrength(text);
  score -= Math.min(0.15, Math.abs(durationSec - band.targetSec) / Math.max(1, band.targetSec) * 0.15);
  return Math.max(0, Math.min(1, Math.round(score * 1000) / 1000));
}

export function temporalIoU(a: { startSec: number; endSec: number }, b: { startSec: number; endSec: number }) {
  const inter = Math.max(0, Math.min(a.endSec, b.endSec) - Math.max(a.startSec, b.startSec));
  const union = (a.endSec - a.startSec) + (b.endSec - b.startSec) - inter;
  return union > 0 ? inter / union : 0;
}

export interface CandidateOptions {
  band: LengthBand;
  durationSec: number;
  /** Candidates per hour of recording, and the overall cap. */
  perHour?: number;
  max?: number;
}

/** Generate the candidate pool, best prior first, without near-identical windows (IoU above 0.6). */
export function generateCandidates(cues: readonly TimedSpeechCue[], segments: readonly TopicSegment[], markers: SignalMarkers,
  options: CandidateOptions): Candidate[] {
  if (!cues.length) return [];
  const { band } = options;
  const cap = Math.min(options.max ?? 400, Math.max(20, Math.ceil((options.durationSec / 3600) * (options.perHour ?? 100))));
  const sentences = sentenceRanges(cues);
  const segmentOf = (cue: number) => Math.max(0, segments.findIndex((s) => cue >= s.firstCue && cue <= s.lastCue));
  const all: Candidate[] = [];

  const make = (firstSentence: number, lastSentence: number, source: string): Candidate | null => {
    const first = sentences[firstSentence]![0];
    const last = sentences[lastSentence]![1];
    const startSec = cues[first]!.startSec;
    const endSec = cues[last]!.endSec;
    const duration = endSec - startSec;
    if (duration < band.minSec || duration > band.maxSec) return null;
    // A short tail after the window catches the reaction to its last line.
    const signals = {
      loud: countIn(markers.loud, startSec, endSec + 3), replayed: countIn(markers.replayed, startSec, endSec + 3),
      reactions: countIn(markers.reactions, startSec, endSec + 4), chat: countIn(markers.chat, startSec, endSec + 15),
      ...(markers.clipped?.length ? { clipped: countIn(markers.clipped, startSec - 2, endSec + 3) } : {}),
    };
    const text = textOf(cues, first, last);
    return { startSec, endSec, firstCue: first, lastCue: last, segment: segmentOf(first), text, source, signals, prior: priorScore(text, duration, signals, band) };
  };

  // Sentence windows: from every sentence start, the end nearest the target length and the longest that fits.
  sentences.forEach((_, s) => {
    const startSec = cues[sentences[s]![0]]!.startSec;
    const segment = segmentOf(sentences[s]![0]);
    let nearTarget: number | null = null;
    let longest: number | null = null;
    for (let e = s; e < sentences.length; e++) {
      if (segmentOf(sentences[e]![0]) !== segment) break;
      const duration = cues[sentences[e]![1]]!.endSec - startSec;
      if (duration > band.maxSec) break;
      if (duration >= band.minSec) {
        if (nearTarget === null || Math.abs(duration - band.targetSec) < Math.abs(cues[sentences[nearTarget]![1]]!.endSec - startSec - band.targetSec)) nearTarget = e;
        longest = e;
      }
    }
    for (const e of new Set([nearTarget, longest])) {
      if (e === null) continue;
      const c = make(s, e, 'SENTENCES');
      if (c) all.push(c);
    }
  });

  // Signal windows: end on the sentence after the reaction, reach back for the setup up to the target length.
  const sentenceAt = (t: number) => sentences.findIndex(([, last]) => cues[last]!.endSec >= t);
  const signalSources: [string, readonly number[] | undefined][] = [
    ['CLIPPED', markers.clipped], ['REACTION', markers.reactions], ['REPLAYED', markers.replayed], ['CHAT', markers.chat], ['LOUD', markers.loud],
  ];
  for (const [source, times] of signalSources) {
    for (const t of times ?? []) {
      // Chat lags the moment; laughter and loud audio follow it closely.
      const anchor = source === 'CHAT' ? t - 10 : t;
      let end = sentenceAt(anchor + 1);
      if (end < 0) end = sentences.length - 1;
      let start = end;
      while (start > 0 && cues[sentences[end]![1]]!.endSec - cues[sentences[start - 1]![0]]!.startSec <= band.targetSec) start--;
      // Too short: extend forward to the minimum length.
      while (end < sentences.length - 1 && cues[sentences[end]![1]]!.endSec - cues[sentences[start]![0]]!.startSec < band.minSec) end++;
      const c = make(start, end, source);
      if (c) all.push(c);
    }
  }

  all.sort((a, b) => b.prior - a.prior || a.startSec - b.startSec);
  const kept: Candidate[] = [];
  for (const c of all) {
    if (kept.length >= cap) break;
    const twin = kept.find((k) => temporalIoU(k, c) > 0.6);
    if (twin) {
      // Same moment found twice: keep the better window, remember every source.
      if (!twin.source.includes(c.source)) twin.source = `${twin.source}+${c.source}`;
      continue;
    }
    kept.push(c);
  }
  return kept;
}

/** TF-IDF vectors (L2-normalized sparse maps) of a set of texts. */
export function tfidfVectors(texts: readonly string[]): Map<string, number>[] {
  const docs = texts.map((t) => contentWords(t));
  const df = new Map<string, number>();
  for (const words of docs) for (const w of new Set(words)) df.set(w, (df.get(w) ?? 0) + 1);
  return docs.map((words) => {
    const tf = new Map<string, number>();
    for (const w of words) tf.set(w, (tf.get(w) ?? 0) + 1);
    const vec = new Map<string, number>();
    let norm = 0;
    for (const [w, n] of tf) {
      const value = n * Math.log((1 + docs.length) / (1 + (df.get(w) ?? 0)) + 1);
      vec.set(w, value);
      norm += value * value;
    }
    norm = Math.sqrt(norm);
    if (norm) for (const [w, v] of vec) vec.set(w, v / norm);
    return vec;
  });
}

export function cosineSimilarity(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>) {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [w, v] of small) dot += v * (large.get(w) ?? 0);
  return dot;
}

export interface MmrOptions {
  /** 1 = relevance only, 0 = diversity only. */
  lambda?: number;
  /** At most this many picks from one topic segment. */
  perSegment?: number;
}

/**
 * Maximal marginal relevance: repeatedly take the candidate with the best relevance minus similarity to
 * what is already picked, skipping time overlaps and segments that already have their share.
 */
export function mmrSelect<T extends { startSec: number; endSec: number; segment: number; text: string }>(items: readonly T[], relevance: readonly number[],
  k: number, options: MmrOptions = {}): T[] {
  const lambda = options.lambda ?? 0.7;
  const perSegment = options.perSegment ?? 2;
  const vectors = tfidfVectors(items.map((i) => i.text));
  const picked: number[] = [];
  const perSeg = new Map<number, number>();
  const remaining = new Set(items.map((_, i) => i));
  while (picked.length < k && remaining.size) {
    let best = -1;
    let bestScore = -Infinity;
    for (const i of remaining) {
      const item = items[i]!;
      if ((perSeg.get(item.segment) ?? 0) >= perSegment) continue;
      if (picked.some((j) => item.startSec < items[j]!.endSec && items[j]!.startSec < item.endSec)) continue;
      const similarity = picked.length ? Math.max(...picked.map((j) => cosineSimilarity(vectors[i]!, vectors[j]!))) : 0;
      const score = lambda * relevance[i]! - (1 - lambda) * similarity;
      if (score > bestScore) { bestScore = score; best = i; }
    }
    if (best < 0) break;
    picked.push(best);
    remaining.delete(best);
    perSeg.set(items[best]!.segment, (perSeg.get(items[best]!.segment) ?? 0) + 1);
  }
  return picked.map((i) => items[i]!);
}
