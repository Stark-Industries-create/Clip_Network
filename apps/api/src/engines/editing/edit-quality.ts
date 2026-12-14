import type { Prisma } from '@prisma/client';
import { scoreViralPotential, type EditCheck, type RetentionRisk, type ViralFactorId } from '@clip-network/clip-engine';

/**
 * What the edit predicted for a version, kept with the version (editSpecJson `quality`) when it renders. Published
 * viewing data is compared against it later to calibrate the viral score and swipe-risk weights; until enough posts
 * have data it is only recorded. The score here leaves published data out on purpose: it is the prediction.
 */
export interface EditQualitySnapshot {
  v: 1;
  viral: number | null;
  coverage: number;
  factors: Partial<Record<ViralFactorId, number | null>>;
  /** Checks flagged on this render. */
  failed: EditCheck['id'][];
  risk: { high: number; medium: number; max: number } | null;
}

export async function editQualitySnapshot(
  tx: Prisma.TransactionClient,
  clip: { id: string; transcript: string },
  media: { durationSec: number; editReview?: EditCheck[] | undefined; retentionRisk?: RetentionRisk | undefined },
): Promise<EditQualitySnapshot> {
  const highlight = await tx.highlight.findUnique({ where: { clipId: clip.id }, select: { scoresJson: true } });
  const words = clip.transcript.trim();
  const score = scoreViralPotential({
    durationSec: media.durationSec,
    moment: highlight ? JSON.parse(highlight.scoresJson) as Record<string, number> : null,
    checks: media.editReview ?? null,
    wordCount: words ? words.split(/\s+/).length : null,
  });
  const risk = media.retentionRisk;
  return {
    v: 1, viral: score.total, coverage: score.coverage,
    factors: Object.fromEntries(score.factors.map((factor) => [factor.id, factor.score])),
    failed: (media.editReview ?? []).filter((check) => !check.ok).map((check) => check.id),
    risk: risk ? {
      high: risk.moments.filter((moment) => moment.level === 'HIGH').length,
      medium: risk.moments.filter((moment) => moment.level === 'MEDIUM').length,
      max: risk.bins.length ? Math.max(...risk.bins) : 0,
    } : null,
  };
}
