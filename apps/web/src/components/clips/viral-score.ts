/** The API's `viralScore` (scoreViralPotential in clip-engine): advisory, explained factor by factor. */
export type ViralFactorId =
  | 'HOOK' | 'RETENTION' | 'STORY' | 'EMOTION' | 'SHAREABILITY' | 'VISUAL' | 'PACING' | 'CAPTIONS' | 'SOUND' | 'PAYOFF' | 'REPLAY';

export interface ViralFactor {
  id: ViralFactorId;
  weight: number;
  score: number | null;
  source: 'MEASURED' | 'ESTIMATED' | 'MISSING';
  evidence: string;
}

export interface ViralScore {
  total: number | null;
  tier: 'EXCEPTIONAL' | 'STRONG' | 'PROMISING' | 'WEAK' | 'LOW' | null;
  coverage: number;
  confidence: 'LOW' | 'MEDIUM' | 'HIGH';
  factors: ViralFactor[];
  weaknesses: { factor: ViralFactorId; atSec?: number; detail: string }[];
}

export const FACTOR_LABELS: Record<ViralFactorId, string> = {
  HOOK: 'Hook', RETENTION: 'Retention', STORY: 'Story and context', EMOTION: 'Emotion', SHAREABILITY: 'Shareability',
  VISUAL: 'Visual editing', PACING: 'Pacing', CAPTIONS: 'Captions', SOUND: 'Sound', PAYOFF: 'Payoff and ending', REPLAY: 'Replay',
};

export const TIER_LABELS: Record<NonNullable<ViralScore['tier']>, string> = {
  EXCEPTIONAL: 'Exceptional', STRONG: 'Strong', PROMISING: 'Promising', WEAK: 'Weak', LOW: 'Low potential',
};

export const SOURCE_LABELS: Record<ViralFactor['source'], string> = {
  MEASURED: 'Measured', ESTIMATED: 'Estimated', MISSING: 'Not measured',
};

/** One line under the score: what it rests on, said plainly. */
export function viralSummary(score: ViralScore) {
  const confidence = score.confidence === 'HIGH' ? 'high' : score.confidence === 'MEDIUM' ? 'medium' : 'low';
  return `${score.coverage}% measured · ${confidence} confidence`;
}

/** A well-formed score from the API, or null (older API, bad data). */
export function readViralScore(value: unknown): ViralScore | null {
  if (!value || typeof value !== 'object') return null;
  const score = value as ViralScore;
  if (!Array.isArray(score.factors) || !Array.isArray(score.weaknesses) || typeof score.coverage !== 'number') return null;
  return score;
}
