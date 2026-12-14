/** The API's `retentionRisk` (mapRetentionRisk in clip-engine): where viewers may swipe away, second by second. */
export type RiskReason = 'LATE_START' | 'NO_SPEECH' | 'SILENCE' | 'STILL_PICTURE' | 'DEAD_PICTURE' | 'SLOW_SPEECH' | 'AFTER_LAST_WORD';

export interface RiskMoment { startSec: number; endSec: number; level: 'HIGH' | 'MEDIUM'; reasons: RiskReason[] }

export interface RetentionRisk { binSec: number; bins: number[]; moments: RiskMoment[] }

export const REASON_LABELS: Record<RiskReason, string> = {
  LATE_START: 'no words yet',
  NO_SPEECH: 'nobody speaking',
  SILENCE: 'quiet',
  STILL_PICTURE: 'picture unchanged',
  DEAD_PICTURE: 'black or frozen picture',
  SLOW_SPEECH: 'slow delivery',
  AFTER_LAST_WORD: 'after the last word',
};

const REASONS = new Set(Object.keys(REASON_LABELS));

/** The map from the API, or null when it is missing or not the shape this page knows. */
export function readRetentionRisk(value: unknown): RetentionRisk | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<RetentionRisk>;
  if (typeof raw.binSec !== 'number' || !(raw.binSec > 0) || !Array.isArray(raw.bins) || !Array.isArray(raw.moments)) return null;
  if (!raw.bins.length || !raw.bins.every((bin) => typeof bin === 'number' && bin >= 0 && bin <= 100)) return null;
  const moments = raw.moments.filter((moment): moment is RiskMoment => Boolean(moment)
    && typeof moment.startSec === 'number' && typeof moment.endSec === 'number' && moment.endSec > moment.startSec
    && (moment.level === 'HIGH' || moment.level === 'MEDIUM')
    && Array.isArray(moment.reasons) && moment.reasons.every((reason) => REASONS.has(reason)));
  return { binSec: raw.binSec, bins: raw.bins, moments };
}

/** Risk band of one second: what colour its bar takes. */
export function riskBand(value: number): 'HIGH' | 'MEDIUM' | 'LOW' {
  return value >= 70 ? 'HIGH' : value >= 50 ? 'MEDIUM' : 'LOW';
}

/** "picture unchanged, quiet": the reasons of a moment, as one phrase. */
export function momentReasons(moment: RiskMoment) {
  const text = moment.reasons.map((reason) => REASON_LABELS[reason]).join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
