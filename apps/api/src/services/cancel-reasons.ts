/**
 * Why people cancel, from the SUBSCRIPTION_CANCEL_REQUESTED conversion events the cancel route records. Each
 * event's metadata is JSON {reason, note, planTier}; reason is one of CANCEL_REASONS or null. Pure, so the
 * grouping can be tested without a database.
 */

export const CANCEL_REASONS = ['TOO_EXPENSIVE', 'NOT_ENOUGH_CLIPS', 'MISSING_FEATURE', 'SWITCHING_TOOL', 'OTHER'] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];

/** Reason recorded as null, missing or something unknown. */
export const NO_REASON = 'NONE';

export interface CancelEventRow { metadataJson: string; createdAt: Date }

export interface CancelReasonsReport {
  reasons: Array<{ reason: CancelReason | typeof NO_REASON; count: number }>;
  notes: Array<{ date: string; planTier: string | null; reason: CancelReason | typeof NO_REASON; note: string }>;
}

function parse(json: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Counts per reason, most common first, and the most recent non-empty notes (newest first). */
export function groupCancelReasons(rows: readonly CancelEventRow[], noteLimit = 10): CancelReasonsReport {
  const counts = new Map<CancelReason | typeof NO_REASON, number>();
  const notes: CancelReasonsReport['notes'] = [];
  const newestFirst = [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  for (const row of newestFirst) {
    const meta = parse(row.metadataJson);
    const reason = CANCEL_REASONS.includes(meta['reason'] as CancelReason) ? (meta['reason'] as CancelReason) : NO_REASON;
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
    const note = typeof meta['note'] === 'string' ? meta['note'].trim() : '';
    if (note && notes.length < noteLimit) {
      notes.push({
        date: row.createdAt.toISOString(),
        planTier: typeof meta['planTier'] === 'string' && meta['planTier'] ? meta['planTier'] : null,
        reason,
        note: note.slice(0, 500),
      });
    }
  }
  const reasons = [...counts.entries()].map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
  return { reasons, notes };
}
