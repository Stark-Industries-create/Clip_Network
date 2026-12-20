import { EDIT_PLAN_SCHEMA_VERSION, type EditPlan, type StoryBeat } from '@clip-network/shared';
import { SENTENCE_END, type TimedSpeechCue } from './caption-engine.js';
import type { TimeRange } from './edit-plan.js';
import { isEmphatic } from './short-edit.js';
import { isKeyword } from './styled-edit.js';

/**
 * Story beats of a finished clip from its timed words, without a model: the opening line is the hook, the last
 * line the payoff, the line said with the most weight in between the peak, and what leads to it the setup.
 * Finished-clip seconds throughout. Beats may leave gaps (between the peak and the payoff, for instance).
 */

/** Shorter clips, or fewer sentences, are a single thought with no beats to plan. */
export const MIN_BEAT_CLIP_SEC = 8;
const MIN_SENTENCES = 3;
/**
 * A pause this long ends a sentence even without punctuation (recognisers often leave it out). When that still
 * finds too few sentences (pauses cut out of the edit), shorter pauses split them.
 */
const SENTENCE_GAPS_SEC = [0.7, 0.35];
/** The hook is the opening line, but never more than this share of the clip. */
const MAX_HOOK_SHARE = 0.3;
const MIN_SETUP_SEC = 0.5;
/** A line shorter than this ("Ah!", "Okay.") is a reaction: never the peak, and it joins the payoff before it. */
const isLine = (sentence: Sentence) => sentence.text.split(/\s+/).length >= 3 && sentence.endSec - sentence.startSec >= 0.8;

interface Sentence { startSec: number; endSec: number; text: string }

const round = (value: number) => Math.round(value * 100) / 100;
const short = (text: string) => (text.length > 120 ? `${text.slice(0, 117).trimEnd()}...` : text);

function sentencesOf(cues: readonly TimedSpeechCue[], gapSec: number): Sentence[] {
  const spoken = cues.filter((cue) => cue.endSec > cue.startSec && cue.text.trim()).sort((a, b) => a.startSec - b.startSec);
  const sentences: Sentence[] = [];
  let current: Sentence | null = null;
  for (const cue of spoken) {
    if (current && cue.startSec - current.endSec >= gapSec) { sentences.push(current); current = null; }
    current = current
      ? { startSec: current.startSec, endSec: cue.endSec, text: `${current.text} ${cue.text.trim()}` }
      : { startSec: cue.startSec, endSec: cue.endSec, text: cue.text.trim() };
    if (SENTENCE_END.test(cue.text.trim())) { sentences.push(current); current = null; }
  }
  if (current) sentences.push(current);
  return sentences;
}

/** How much weight a line carries: a question or exclamation, numbers, key words; later lines win ties. */
function weight(sentence: Sentence, keywords: readonly string[]) {
  const words = sentence.text.split(/\s+/);
  return (isEmphatic(sentence.text, keywords) ? 2 : 0) + (/[!?]["')\]]?$/.test(sentence.text) ? 1 : 0)
    + Math.min(3, words.filter((word) => isKeyword(word, keywords)).length);
}

export function planStoryBeats(cues: readonly TimedSpeechCue[] | null, durationSec: number, keywords: readonly string[] = []): StoryBeat[] {
  if (!cues?.length || durationSec < MIN_BEAT_CLIP_SEC) return [];
  const found = SENTENCE_GAPS_SEC.map((gap) => sentencesOf(cues, gap).filter((sentence) => sentence.startSec < durationSec));
  const sentences = found.find((list) => list.length >= MIN_SENTENCES);
  if (!sentences) return [];
  const first = sentences[0]!;
  // The payoff is the last full line, with any closing reaction after it.
  let lastLineIndex = sentences.length - 1;
  while (lastLineIndex > 1 && !isLine(sentences[lastLineIndex]!)) lastLineIndex -= 1;
  const payoffIndex = lastLineIndex > 1 ? lastLineIndex : sentences.length - 1;
  const last = sentences[payoffIndex]!;
  const hookEnd = Math.min(first.endSec, Math.max(first.startSec + 1, durationSec * MAX_HOOK_SHARE));
  const beats: StoryBeat[] = [{ kind: 'HOOK', startSec: 0, endSec: round(hookEnd), text: short(first.text) }];
  // The peak: the weightiest middle line; with no clear one, the middle line nearest two thirds in.
  const middle = sentences.slice(1, payoffIndex);
  const candidates = middle.filter(isLine).length ? middle.filter(isLine) : middle;
  const scored = candidates.map((sentence) => ({ sentence, score: weight(sentence, keywords) }));
  const best = Math.max(...scored.map((item) => item.score));
  const peak = best > 0
    ? scored.filter((item) => item.score === best).at(-1)!.sentence
    : candidates.reduce((a, b) => (Math.abs(b.startSec - durationSec * 0.66) < Math.abs(a.startSec - durationSec * 0.66) ? b : a));
  if (peak.startSec - hookEnd >= MIN_SETUP_SEC) {
    const setup = middle.filter((sentence) => sentence.startSec >= first.endSec - 0.01 && sentence.endSec <= peak.startSec + 0.01);
    beats.push({ kind: 'SETUP', startSec: round(hookEnd), endSec: round(peak.startSec), text: short(setup.map((s) => s.text).join(' ')) });
  }
  beats.push({ kind: 'PEAK', startSec: round(Math.max(peak.startSec, hookEnd)), endSec: round(peak.endSec), text: short(peak.text) });
  if (durationSec - last.startSec > 0.3) beats.push({ kind: 'PAYOFF', startSec: round(last.startSec), endSec: round(durationSec), text: short(last.text) });
  return beats.filter((beat) => beat.endSec > beat.startSec);
}

/** The plan a render stores with its version (EditPlanSchema). */
export function buildEditPlan(segments: readonly TimeRange[], beats: readonly StoryBeat[], coldOpen: readonly TimeRange[] | null = null): EditPlan {
  const ranges = (list: readonly TimeRange[]) => list.map(({ startSec, endSec }) => ({ startSec: round(startSec), endSec: round(endSec) }));
  return {
    schemaVersion: EDIT_PLAN_SCHEMA_VERSION,
    segments: ranges(segments),
    ...(coldOpen?.length ? { coldOpen: ranges(coldOpen) } : {}),
    beats: [...beats],
  };
}
