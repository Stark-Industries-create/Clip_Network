/**
 * Momentum: the small signs of progress the signed-in app shows so steady work feels rewarding. A week of
 * tally marks (clips approved and posts out, per day), the run of days in a row with any, and the next round-number
 * milestone. Everything here is computed from the clip list the pages already load; nothing is stored on the server.
 */

/** Posts that reached the platform. */
const POSTED = ['PUBLISHED_LIVE', 'PUBLISHED_SANDBOX', 'SUBMITTED', 'PUBLISHED'];

export type MomentumClip = {
  approvalStatus?: string;
  approvedAt?: string | null;
  publishPosts?: { status: string; publishedAt?: string | null }[];
};

export type TallyDay = { key: string; label: string; date: Date; approved: number; posted: number; today: boolean };

/** Local calendar day, as yyyy-mm-dd, so "today" matches the person's clock. */
export function dayKey(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function activityByDay(clips: MomentumClip[]): Map<string, { approved: number; posted: number }> {
  const days = new Map<string, { approved: number; posted: number }>();
  const bump = (iso: string | null | undefined, field: 'approved' | 'posted') => {
    if (!iso) return;
    const at = new Date(iso);
    if (Number.isNaN(at.getTime())) return;
    const key = dayKey(at);
    const day = days.get(key) ?? { approved: 0, posted: 0 };
    day[field] += 1;
    days.set(key, day);
  };
  for (const clip of clips) {
    if (clip.approvalStatus === 'APPROVED') bump(clip.approvedAt, 'approved');
    for (const post of clip.publishPosts ?? []) if (POSTED.includes(post.status)) bump(post.publishedAt, 'posted');
  }
  return days;
}

/** The last seven days, oldest first, ending today. */
export function weekTally(clips: MomentumClip[], now = new Date()): TallyDay[] {
  const days = activityByDay(clips);
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (6 - index));
    const key = dayKey(date);
    const found = days.get(key) ?? { approved: 0, posted: 0 };
    return { key, date, label: date.toLocaleDateString(undefined, { weekday: 'short' }), today: index === 6, ...found };
  });
}

/**
 * Days in a row with at least one clip approved or posted. A run that ended yesterday still counts, so the
 * streak does not read zero first thing in the morning; it breaks only after a whole day with nothing.
 */
export function streak(clips: MomentumClip[], now = new Date()): number {
  const days = activityByDay(clips);
  const active = (offset: number) => days.has(dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset)));
  let offset = active(0) ? 0 : 1;
  let run = 0;
  while (active(offset)) { run += 1; offset += 1; }
  return run;
}

export const MILESTONES = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];

/** The next round number above `count`, and the one before it (for a progress ruler between the two). */
export function nextMilestone(count: number): { from: number; to: number } | null {
  const to = MILESTONES.find((m) => m > count);
  if (to === undefined) return null;
  const from = [...MILESTONES].reverse().find((m) => m <= count) ?? 0;
  return { from, to };
}

/** The highest milestone reached going from `before` to `after`, if any was crossed. */
export function crossedMilestone(before: number, after: number): number | null {
  const crossed = MILESTONES.filter((m) => m > before && m <= after);
  return crossed.length ? crossed[crossed.length - 1] : null;
}

export function approvedCount(clips: MomentumClip[]): number {
  return clips.filter((clip) => clip.approvalStatus === 'APPROVED').length;
}

export function postedCount(clips: MomentumClip[]): number {
  return clips.reduce((sum, clip) => sum + (clip.publishPosts ?? []).filter((post) => POSTED.includes(post.status)).length, 0);
}

export type MilestoneKind = 'approved' | 'posted';

/** The line a milestone toast shows. */
export function milestoneMessage(kind: MilestoneKind, count: number): string {
  const next = nextMilestone(count)?.to;
  const onward = next ? ` Next stop: ${next.toLocaleString()}.` : '';
  if (kind === 'approved') return count === 1 ? 'Your first clip is approved. It goes out on its schedule.' : `${count.toLocaleString()} clips approved.${onward}`;
  return count === 1 ? 'Your first post is live.' : `${count.toLocaleString()} posts live.${onward}`;
}

/**
 * Compares the counts with the last ones seen in this browser and returns the milestones newly crossed.
 * The first time a workspace is seen, the counts are only recorded, so people who already have clips are not
 * greeted with a burst of old milestones.
 */
export function checkMilestones(
  workspaceId: string,
  counts: Record<MilestoneKind, number>,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof window !== 'undefined' ? window.localStorage : null,
): { kind: MilestoneKind; count: number }[] {
  if (!storage) return [];
  const key = `cn_milestones_${workspaceId}`;
  let seen: Partial<Record<MilestoneKind, number>> | null = null;
  try { seen = JSON.parse(storage.getItem(key) ?? 'null'); } catch { seen = null; }
  const found: { kind: MilestoneKind; count: number }[] = [];
  if (seen) {
    for (const kind of ['approved', 'posted'] as const) {
      const hit = crossedMilestone(seen[kind] ?? 0, counts[kind]);
      if (hit !== null) found.push({ kind, count: hit });
    }
  }
  // Never move the mark down: a rejected or deleted clip must not let the same milestone fire twice.
  const next = {
    approved: Math.max(seen?.approved ?? 0, counts.approved),
    posted: Math.max(seen?.posted ?? 0, counts.posted),
  };
  try { storage.setItem(key, JSON.stringify(next)); } catch { /* private mode: no milestones, nothing breaks */ }
  return found;
}
