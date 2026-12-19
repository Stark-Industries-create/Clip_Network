import type { TimeRange } from './edit-plan.js';

/**
 * Pauses measured against the clip's own noise floor (docs/ENGINE_SOTA_PLAN.md, E).
 *
 * A fixed -35 dB silence threshold suits a voice on a quiet mic. Under game audio or music the "silence" between
 * words sits above -35 dB, so no pause was ever found and nothing was cut; on a quiet, distant mic the soft ends of
 * words sit below it and were cut. Here the threshold comes from the clip itself: the quiet floor (10th percentile of
 * short-window loudness) and the speech level (90th percentile), with the threshold 40% of the way from floor to
 * speech. When the two are too close to tell apart, no pauses are reported: cutting nothing beats cutting words.
 */

/** Window length the levels are measured over (asetnsamples at 48 kHz: 2400 samples). */
export const LEVEL_WINDOW_SEC = 0.05;
/** Floor and speech this close together cannot be told apart. */
const MIN_SPREAD_DB = 10;
const SHARE_OF_SPREAD = 0.4;
/** Thresholds are kept inside this range whatever the measurement says. */
export const SILENCE_DB_RANGE = { min: -50, max: -20 } as const;
/** Digital silence (-inf) counts as this level. */
const SILENT_DB = -120;

/** RMS levels in dB, one per window, from an FFmpeg `astats` + `ametadata=print` log. */
export function parseRmsLevels(log: string): number[] {
  const levels: number[] = [];
  for (const match of log.matchAll(/lavfi\.astats\.Overall\.RMS_level=(-?inf|-?\d+(?:\.\d+)?)/g)) {
    const value = match[1]!;
    levels.push(value.endsWith('inf') ? SILENT_DB : Number(value));
  }
  return levels;
}

function percentile(sorted: readonly number[], share: number) {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(share * (sorted.length - 1))))]!;
}

/** The silence threshold for these levels in dB, or null when speech cannot be told from the floor. */
export function adaptiveSilenceDb(levels: readonly number[]): number | null {
  const finite = levels.filter((level) => Number.isFinite(level)).sort((a, b) => a - b);
  if (finite.length < 20) return null;
  const floor = percentile(finite, 0.1);
  const speech = percentile(finite, 0.9);
  if (speech - floor < MIN_SPREAD_DB) return null;
  const threshold = floor + (speech - floor) * SHARE_OF_SPREAD;
  return Math.round(Math.min(SILENCE_DB_RANGE.max, Math.max(SILENCE_DB_RANGE.min, threshold)) * 10) / 10;
}

/** Runs of windows quieter than `thresholdDb` lasting at least `minSec`, in clip seconds. */
export function silencesFromLevels(levels: readonly number[], thresholdDb: number, minSec: number,
  windowSec = LEVEL_WINDOW_SEC, clipDurationSec = levels.length * windowSec): TimeRange[] {
  const silences: TimeRange[] = [];
  let start: number | null = null;
  const close = (endIndex: number) => {
    if (start === null) return;
    const endSec = Math.min(clipDurationSec, endIndex * windowSec);
    if (endSec - start >= minSec - 1e-9) silences.push({ startSec: Math.round(start * 1000) / 1000, endSec: Math.round(endSec * 1000) / 1000 });
    start = null;
  };
  levels.forEach((level, index) => {
    const quiet = !Number.isFinite(level) || level < thresholdDb;
    if (quiet && start === null) start = index * windowSec;
    if (!quiet) close(index);
  });
  close(levels.length);
  return silences;
}
