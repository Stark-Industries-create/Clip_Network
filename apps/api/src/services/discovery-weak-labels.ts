import type { PrismaClient } from '@prisma/client';
import type { EvalCase } from './discovery-eval.js';

/**
 * Weak golden-set cases from review history (docs/HIGHLIGHT_DISCOVERY_PLAN.md, D0). An approved clip is
 * a moment someone wanted, at the boundaries of the version they kept (their trims are boundary labels);
 * a rejected clip is a negative. These only cover moments the pipeline already picked, so they can test
 * precision and boundaries but not recall; human-labelled cases are needed for that.
 */
export interface WeakLabelOptions {
  since: Date;
  workspaceId?: string | undefined;
  /** At most this many recordings, most recently reviewed first. */
  limit?: number;
}

export async function weakLabelCases(prisma: PrismaClient, options: WeakLabelOptions): Promise<EvalCase[]> {
  const reviews = await prisma.reviewEvent.findMany({
    where: { action: { in: ['APPROVE', 'REJECT'] }, createdAt: { gte: options.since }, ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
      clip: { sourceVideoId: { not: null } } },
    select: { clipId: true, action: true, clip: { select: { startSec: true, endSec: true, sourceVideoId: true, currentVersion: true } } },
    orderBy: { createdAt: 'desc' }, take: 20_000,
  });
  // The latest decision about each clip.
  const latest = new Map<string, (typeof reviews)[number]>();
  for (const review of reviews) if (!latest.has(review.clipId)) latest.set(review.clipId, review);

  const versions = await prisma.clipVersion.findMany({
    where: { clipId: { in: [...latest.keys()] } }, select: { clipId: true, version: true, editSpecJson: true },
  });
  const keptSpan = new Map<string, { startSec: number; endSec: number }>();
  for (const v of versions) {
    const review = latest.get(v.clipId);
    if (!review || v.version !== review.clip.currentVersion) continue;
    try {
      const spec = JSON.parse(v.editSpecJson) as { startSec?: unknown; endSec?: unknown };
      if (typeof spec.startSec === 'number' && typeof spec.endSec === 'number' && spec.endSec > spec.startSec) {
        keptSpan.set(v.clipId, { startSec: spec.startSec, endSec: spec.endSec });
      }
    } catch { /* an unreadable spec keeps the clip's own range */ }
  }

  const byRecording = new Map<string, { labels: EvalCase['labels']; negatives: EvalCase['negatives'] }>();
  for (const [clipId, review] of latest) {
    const recording = review.clip.sourceVideoId!;
    const entry = byRecording.get(recording) ?? byRecording.set(recording, { labels: [], negatives: [] }).get(recording)!;
    const span = keptSpan.get(clipId) ?? { startSec: review.clip.startSec, endSec: review.clip.endSec };
    if (review.action === 'APPROVE') entry.labels.push({ ...span, labeller: 'review-history' });
    else entry.negatives.push(span);
  }
  const ids = [...byRecording.keys()].filter((id) => byRecording.get(id)!.labels.length > 0).slice(0, options.limit ?? 200);
  const recordings = await prisma.channelVideo.findMany({
    where: { id: { in: ids } },
    select: { id: true, title: true, durationSec: true, transcript: { select: { objectKey: true, language: true } } },
  });
  return recordings.map((r) => {
    const entry = byRecording.get(r.id)!;
    const byStart = (a: { startSec: number }, b: { startSec: number }) => a.startSec - b.startSec;
    return {
      id: `weak-${r.id}`, title: r.title, language: r.transcript?.language ?? 'en', format: 'OTHER' as const, durationSec: r.durationSec,
      manifestKey: r.transcript?.objectKey, labelSource: 'WEAK' as const,
      labels: entry.labels.sort(byStart), negatives: entry.negatives.sort(byStart),
    };
  });
}
