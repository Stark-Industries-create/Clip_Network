import type { PrismaClient } from '@prisma/client';

/**
 * How the newest clips are doing against what the same account usually gets.
 *
 * A clip's total keeps growing, so yesterday's post always looks worse than last month's. Posts are therefore compared at
 * the same age, from the numbers stored 24 hours, 72 hours and 7 days after posting, and only within one account.
 */

/** Hours after posting for each stored checkpoint (PostMetricSnapshot.stage). */
const STAGE_HOURS: Record<number, number> = { 1: 24, 2: 72, 3: 168 };
export const RECENT_POSTS = 3;
/** How many earlier posts make "usual", and the fewest that say anything. */
const USUAL_POSTS = 10;
const USUAL_MIN = 3;

export interface StagedPost { postId: string; accountId: string; publishedAt: number; stages: ReadonlyMap<number, number> }
export interface UsualViews { hours: number; views: number; usualViews: number; changePct: number; comparedWith: number }

const median = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/** The post's latest checkpoint against the median of the account's earlier posts at that age; null when too few exist. */
export function againstUsual(post: StagedPost, posts: readonly StagedPost[]): UsualViews | null {
  const earlier = posts.filter((other) => other.accountId === post.accountId && other.publishedAt < post.publishedAt)
    .sort((a, b) => b.publishedAt - a.publishedAt);
  for (const stage of [3, 2, 1]) {
    const views = post.stages.get(stage);
    if (views === undefined) continue;
    const same = earlier.flatMap((other) => other.stages.get(stage) ?? []).slice(0, USUAL_POSTS);
    if (same.length < USUAL_MIN) continue;
    const usualViews = Math.round(median(same));
    if (!usualViews) continue;
    return { hours: STAGE_HOURS[stage]!, views, usualViews, changePct: Math.round(((views - usualViews) / usualViews) * 100), comparedWith: same.length };
  }
  return null;
}

/** Comparisons for the given posts. Earlier posts are looked up beyond any date filter: "usual" does not depend on it. */
export async function usualFor(prisma: PrismaClient, workspaceId: string, postIds: readonly string[]) {
  const result = new Map<string, UsualViews>();
  if (!postIds.length) return result;
  const targets = await prisma.publishPost.findMany({ where: { workspaceId, id: { in: [...postIds] } }, select: { socialAccountId: true } });
  const accountIds = [...new Set(targets.map((post) => post.socialAccountId))];
  const lists = await Promise.all(accountIds.map((socialAccountId) => prisma.publishPost.findMany({
    where: { workspaceId, socialAccountId, status: 'PUBLISHED_LIVE', publishedAt: { not: null } },
    orderBy: { publishedAt: 'desc' }, take: 60,
    select: {
      id: true, socialAccountId: true, publishedAt: true,
      metricSnapshots: { where: { sourceMode: 'LIVE_PLATFORM_API', stage: { in: [1, 2, 3] } }, orderBy: { capturedAt: 'asc' }, select: { stage: true, views: true } },
    },
  })));
  const staged: StagedPost[] = lists.flat().map((post) => ({
    postId: post.id, accountId: post.socialAccountId, publishedAt: post.publishedAt!.getTime(),
    stages: new Map(post.metricSnapshots.map((snap) => [snap.stage!, snap.views])),
  }));
  for (const post of staged) {
    if (!postIds.includes(post.postId)) continue;
    const usual = againstUsual(post, staged);
    if (usual) result.set(post.postId, usual);
  }
  return result;
}
