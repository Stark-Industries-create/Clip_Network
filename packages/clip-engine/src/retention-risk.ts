import type { TimedSpeechCue } from './caption-engine.js';

/**
 * Where viewers are most likely to swipe away, second by second, estimated from what the render measures: when
 * words are spoken, how long the picture goes without changing, quiet stretches, black or frozen picture and the
 * dead air after the last word. It is an estimate from the edit, not watch data: the platforms report real
 * retention only after posting, and these weights are starting points to calibrate against it.
 */

export interface RiskSpan { startSec: number; endSec: number }

export interface RetentionRiskInput {
  durationSec: number;
  /** Words on the finished timeline (cues, with their word timings when known), or null when none are timed. */
  finishedCues: readonly TimedSpeechCue[] | null;
  /** Finished-clip times where the picture changes: joins, zoom and speaker shot changes, cutaway edges. */
  visualChanges: readonly number[];
  /** Measured silence in the finished audio, when the render measured it. */
  silence?: readonly RiskSpan[];
  /** Measured black or frozen picture in the finished video. */
  deadPicture?: readonly RiskSpan[];
}

export type RiskReason = 'LATE_START' | 'NO_SPEECH' | 'SILENCE' | 'STILL_PICTURE' | 'DEAD_PICTURE' | 'SLOW_SPEECH' | 'AFTER_LAST_WORD';

export interface RiskMoment {
  startSec: number;
  endSec: number;
  level: 'HIGH' | 'MEDIUM';
  reasons: RiskReason[];
}

export interface RetentionRisk {
  /** Seconds per bin. */
  binSec: number;
  /** Risk per bin, 0 (holds attention) to 100 (most likely to lose viewers). */
  bins: number[];
  /** Stretches worth a look, in clip order. */
  moments: RiskMoment[];
}

/** Picture unchanged for longer than this starts to add risk. */
export const STILL_RISK_AFTER_SEC = 4;
/** A gap between words longer than this counts as no speech. */
const SPEECH_GAP_SEC = 1.2;
const HIGH_RISK = 70;
const MEDIUM_RISK = 50;

const round2 = (value: number) => Math.round(value * 100) / 100;

function wordSpans(cues: readonly TimedSpeechCue[] | null): RiskSpan[] {
  if (!cues) return [];
  return cues.flatMap((cue) => (cue.words?.length ? cue.words : [cue]))
    .map((word) => ({ startSec: word.startSec, endSec: word.endSec }))
    .filter((span) => Number.isFinite(span.startSec) && span.endSec > span.startSec)
    .sort((a, b) => a.startSec - b.startSec);
}

const overlaps = (span: RiskSpan, from: number, to: number) => span.startSec < to && span.endSec > from;

/** The risk map of a finished clip. Pure: the same measurements always give the same map. */
export function mapRetentionRisk(input: RetentionRiskInput): RetentionRisk {
  const binSec = 1;
  const count = Math.max(0, Math.ceil(input.durationSec / binSec - 1e-6));
  const words = wordSpans(input.finishedCues);
  const timed = words.length > 0;
  const firstWord = timed ? words[0]!.startSec : null;
  const lastWord = timed ? Math.max(...words.map((word) => word.endSec)) : null;
  const changes = [...input.visualChanges].filter((t) => t > 0 && t < input.durationSec).sort((a, b) => a - b);

  const bins: number[] = [];
  const reasonsByBin: RiskReason[][] = [];
  for (let index = 0; index < count; index++) {
    const from = index * binSec;
    const to = Math.min(input.durationSec, from + binSec);
    const middle = (from + to) / 2;
    let risk = 0;
    const reasons: RiskReason[] = [];
    const add = (amount: number, reason: RiskReason) => {
      if (amount <= 0) return;
      risk += amount;
      if (!reasons.includes(reason)) reasons.push(reason);
    };

    if (timed) {
      // The opening second decides most swipes: no word yet is the biggest single risk.
      if (firstWord! > 1 && to <= firstWord!) add(from < 1 ? 55 : 50, 'LATE_START');
      const speaking = words.some((word) => overlaps({ startSec: word.startSec - SPEECH_GAP_SEC / 2, endSec: word.endSec + SPEECH_GAP_SEC / 2 }, from, to));
      if (!speaking && from >= firstWord! && to <= lastWord!) add(35, 'NO_SPEECH');
      if (from >= lastWord! + 1.5) add(55, 'AFTER_LAST_WORD');
      // Slow delivery: fewer than 1.5 words a second over the 3 s around this second, while someone is speaking.
      const windowFrom = Math.max(0, middle - 1.5);
      const windowTo = Math.min(input.durationSec, middle + 1.5);
      const inWindow = words.filter((word) => word.startSec >= windowFrom && word.startSec < windowTo).length;
      if (speaking && middle >= firstWord! && windowTo - windowFrom >= 2 && inWindow / (windowTo - windowFrom) < 1.5) add(15, 'SLOW_SPEECH');
    }
    if ((input.silence ?? []).some((span) => overlaps(span, from, to) && span.endSec - span.startSec >= 1)) add(25, 'SILENCE');
    if ((input.deadPicture ?? []).some((span) => overlaps(span, from, to))) add(60, 'DEAD_PICTURE');

    // Time since the picture last changed, at the middle of this second.
    const lastChange = [0, ...changes].filter((t) => t <= middle).at(-1)!;
    const still = middle - lastChange;
    if (still > STILL_RISK_AFTER_SEC) add(Math.min(40, Math.round((still - STILL_RISK_AFTER_SEC) * 6)), 'STILL_PICTURE');

    bins.push(Math.min(100, Math.round(risk)));
    reasonsByBin.push(reasons);
  }

  const moments: RiskMoment[] = [];
  for (let index = 0; index < bins.length; index++) {
    if (bins[index]! < MEDIUM_RISK) continue;
    const start = index;
    while (index + 1 < bins.length && bins[index + 1]! >= MEDIUM_RISK) index++;
    const slice = bins.slice(start, index + 1);
    const all = [...new Set(reasonsByBin.slice(start, index + 1).flat())];
    // A pause already says the delivery is slow at its edges; naming both reads as a contradiction.
    const reasons = all.includes('NO_SPEECH') || all.includes('LATE_START') ? all.filter((reason) => reason !== 'SLOW_SPEECH') : all;
    moments.push({
      startSec: round2(start * binSec), endSec: round2(Math.min(input.durationSec, (index + 1) * binSec)),
      level: Math.max(...slice) >= HIGH_RISK ? 'HIGH' : 'MEDIUM', reasons,
    });
  }
  return { binSec, bins, moments };
}
