import type { Prisma, PrismaClient } from '@prisma/client';
import type { AnalyticsQuery } from '@clip-network/shared';
import { PRIVATE_NOTICES } from '../../integrations/post-metrics.js';
import { SOCIAL_PLATFORM_NAMES } from '../../integrations/publishing.js';
import { csvCell } from '../campaign/service.js';
import { withEffectiveLimits } from '../../billing-period.js';
import { signedThumbnail } from '../editing/video-clip-view.js';
import { RECENT_POSTS, usualFor } from './recent-posts.js';

/**
 * Workspace analytics with filters. Rules that keep the numbers honest:
 * - Totals, charts and insights count only numbers read from the platforms. Test posts get sample
 *   numbers; those rows are listed (marked as samples) but never added into a total.
 * - A number a platform does not report is null ("not reported"), never 0: YouTube does not report
 *   shares, only Facebook reports average watch time, and no platform reports completion rate.
 */

const DAY = 86_400_000;

/** Fields each platform's stats do not include. */
const NOT_REPORTED: Record<string, readonly ('shares' | 'watchTimeAvgSec')[]> = {
  YOUTUBE_SHORTS: ['shares', 'watchTimeAvgSec'],
  INSTAGRAM_REELS: ['watchTimeAvgSec'],
  TIKTOK: ['watchTimeAvgSec'],
  X: ['watchTimeAvgSec'],
  FACEBOOK_REELS: [],
};

export type MetricSource = 'PLATFORM' | 'SAMPLE' | 'WAITING';

export interface PostRow {
  postId: string;
  clipId: string;
  title: string;
  creatorName: string;
  platform: string;
  accountHandle: string;
  publishedAt: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  watchTimeAvgSec: number | null;
  completionRatePct: number | null;
  /** Average share of the clip watched, 0-100; null when the platform did not report it. */
  avgViewPct: number | null;
  /** Share of viewers still watching about 3 seconds in, 0-100; only YouTube reports it. */
  hookHoldPct: number | null;
  /** Instagram: share of viewers who swiped away in the first seconds, 0-100. */
  skipRatePct: number | null;
  source: MetricSource;
  /** Kept for older web builds. */
  sourceMode: string;
  metricsCheckedAt: Date | null;
  metricsError: string | null;
}

function range(query: AnalyticsQuery) {
  if (!query.from && !query.to) return undefined;
  return {
    ...(query.from ? { gte: new Date(`${query.from}T00:00:00.000Z`) } : {}),
    // Inclusive end day.
    ...(query.to ? { lt: new Date(new Date(`${query.to}T00:00:00.000Z`).getTime() + DAY) } : {}),
  };
}

const sum = (values: (number | null)[]) => {
  const present = values.filter((value): value is number => value !== null);
  return present.length ? present.reduce((total, value) => total + value, 0) : null;
};
const average = (values: (number | null)[]) => {
  const present = values.filter((value): value is number => value !== null);
  return present.length ? Math.round((present.reduce((total, value) => total + value, 0) / present.length) * 10) / 10 : null;
};

/** Clip ids in a campaign: clips that campaign has checked. */
async function campaignClipIds(prisma: PrismaClient, workspaceId: string, campaignId: string) {
  const rows = await prisma.complianceResult.findMany({ where: { workspaceId, campaignId }, select: { clipId: true }, distinct: ['clipId'] });
  return rows.map((row) => row.clipId);
}

/** Published (or failed, cancelled, waiting) posts and the clips behind them, filtered. */
async function loadFiltered(prisma: PrismaClient, workspaceId: string, query: AnalyticsQuery) {
  const when = range(query);
  const inCampaign = query.campaignId ? await campaignClipIds(prisma, workspaceId, query.campaignId) : undefined;
  const clipFilter: Prisma.ClipJobWhereInput = {
    workspaceId,
    ...(query.creatorId ? { creatorId: query.creatorId } : {}),
    ...(inCampaign ? { id: { in: inCampaign } } : {}),
  };
  const postWhere: Prisma.PublishPostWhereInput = {
    workspaceId,
    ...(query.platform ? { platform: query.platform } : {}),
    ...(query.accountId ? { socialAccountId: query.accountId } : {}),
    ...(query.creatorId || inCampaign ? { clipJob: clipFilter } : {}),
    // A post counts on the day it went out; one that has not gone out, on the day it was made.
    ...(when ? { OR: [{ publishedAt: when }, { publishedAt: null, createdAt: when }] } : {}),
  };
  const clipWhere: Prisma.ClipJobWhereInput = {
    ...clipFilter,
    ...(when ? { createdAt: when } : {}),
    ...(query.platform || query.accountId ? { publishPosts: { some: {
      ...(query.platform ? { platform: query.platform } : {}),
      ...(query.accountId ? { socialAccountId: query.accountId } : {}),
    } } } : {}),
  };
  const [posts, clips] = await Promise.all([
    prisma.publishPost.findMany({
      where: postWhere,
      select: {
        id: true, clipJobId: true, platform: true, status: true, publishedAt: true, createdAt: true,
        metricsCheckedAt: true, metricsError: true,
        clipJob: { select: { title: true, thumbnailKey: true, creator: { select: { displayName: true } } } },
        socialAccount: { select: { accountHandle: true } },
        metricSnapshots: { orderBy: { capturedAt: 'desc' }, take: 20 },
      },
    }),
    prisma.clipJob.findMany({
      where: clipWhere,
      select: { id: true, compliancePassed: true, approvalStatus: true, executionStatus: true, durationMs: true },
    }),
  ]);
  return { posts, clips, when };
}

type LoadedPost = Awaited<ReturnType<typeof loadFiltered>>['posts'][number];

/** One published post's numbers: from the platform, sample numbers for a test post, or nothing yet. */
export function postRow(post: LoadedPost): PostRow {
  const live = post.status === 'PUBLISHED_LIVE';
  // A real post only counts numbers read from its platform (older builds stored simulated ones).
  const snap = post.metricSnapshots.find((s) => (live ? s.sourceMode === 'LIVE_PLATFORM_API' : s.sourceMode === 'SANDBOX_SIMULATED'));
  const source: MetricSource = !snap ? 'WAITING' : live ? 'PLATFORM' : 'SAMPLE';
  const missing = live ? NOT_REPORTED[post.platform] ?? ['watchTimeAvgSec'] : [];
  return {
    postId: post.id,
    clipId: post.clipJobId,
    title: post.clipJob.title,
    creatorName: post.clipJob.creator.displayName,
    platform: post.platform,
    accountHandle: post.socialAccount.accountHandle,
    publishedAt: post.publishedAt?.toISOString() ?? null,
    views: snap?.views ?? null,
    likes: snap?.likes ?? null,
    comments: snap?.comments ?? null,
    // YouTube reports shares only through Analytics; newer snapshots say whether it did.
    shares: snap && (!missing.includes('shares') || (snap.metricsVersion >= 2 && snap.sharesReported)) ? snap.shares : null,
    watchTimeAvgSec: snap && !missing.includes('watchTimeAvgSec') && snap.watchTimeAvgSec > 0 ? snap.watchTimeAvgSec : null,
    // No platform API reports how many viewers watched to the end; sample posts keep their sample value.
    completionRatePct: snap && !live ? snap.completionRatePct : null,
    avgViewPct: snap?.avgViewPct ?? null,
    hookHoldPct: snap?.hookHoldPct ?? null,
    skipRatePct: snap?.skipRatePct ?? null,
    source,
    sourceMode: source === 'PLATFORM' ? 'LIVE_PLATFORM_API' : source === 'SAMPLE' ? 'SANDBOX_SIMULATED' : 'AWAITING_PLATFORM_METRICS',
    metricsCheckedAt: post.metricsCheckedAt,
    metricsError: post.metricsError,
  };
}

/** Lists for the filter menus. */
async function filterOptions(prisma: PrismaClient, workspaceId: string) {
  const [creators, accounts, campaigns] = await Promise.all([
    prisma.creatorAccount.findMany({ where: { workspaceId }, select: { id: true, displayName: true }, orderBy: { displayName: 'asc' } }),
    prisma.socialAccount.findMany({ where: { workspaceId }, select: { id: true, platform: true, accountHandle: true }, orderBy: { accountHandle: 'asc' } }),
    prisma.campaign.findMany({ where: { workspaceId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  return {
    creators: creators.map((c) => ({ id: c.id, name: c.displayName })),
    accounts: accounts.map((a) => ({ id: a.id, name: `${a.accountHandle} (${SOCIAL_PLATFORM_NAMES[a.platform] ?? a.platform})`, platform: a.platform })),
    campaigns: campaigns.map((c) => ({ id: c.id, name: c.name })),
    platforms: Object.keys(NOT_REPORTED).map((id) => ({ id, name: SOCIAL_PLATFORM_NAMES[id] ?? id })),
  };
}

export async function buildAnalytics(prisma: PrismaClient, workspaceId: string, query: AnalyticsQuery) {
  const { posts, clips, when } = await loadFiltered(prisma, workspaceId, query);
  const [workspace, detectedVideosCount, creators, options] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { id: true, planTier: true, subscriptionStatus: true, createdAt: true, clipsUsedThisPeriod: true, monthlyClipLimit: true } })
      .then((row) => row && withEffectiveLimits(prisma, row)),
    prisma.channelVideo.count({ where: {
      workspaceId, ...(query.creatorId ? { creatorId: query.creatorId } : {}), ...(when ? { detectedAt: when } : {}),
    } }),
    prisma.creatorAccount.findMany({
      where: { workspaceId, ...(query.creatorId ? { id: query.creatorId } : {}) },
      include: { _count: { select: { clips: true, routes: true, channelVideos: true } } },
    }),
    filterOptions(prisma, workspaceId),
  ]);

  const totalClips = clips.length;
  const compliantCount = clips.filter((c) => c.compliancePassed).length;
  const approvedCount = clips.filter((c) => c.approvalStatus === 'APPROVED').length;
  const pendingCount = clips.filter((c) => c.approvalStatus === 'AWAITING_APPROVAL').length;
  const failedCount = clips.filter((c) => c.executionStatus === 'FAILED').length;
  const avgDurationMs = totalClips ? Math.round(clips.reduce((acc, c) => acc + c.durationMs, 0) / totalClips) : 0;
  const published = posts.filter((p) => p.status.startsWith('PUBLISHED'));
  const rows = published.map(postRow);
  const counted = rows.filter((row) => row.source === 'PLATFORM');
  const sampleCount = rows.filter((row) => row.source === 'SAMPLE').length;
  const waitingCount = rows.filter((row) => row.source === 'WAITING').length;

  const platformMap = new Map<string, PostRow[]>();
  for (const row of counted) platformMap.set(row.platform, [...(platformMap.get(row.platform) ?? []), row]);
  const platformBreakdown = [...platformMap].map(([platform, list]) => {
    const views = sum(list.map((r) => r.views)) ?? 0;
    const engaged = (sum(list.map((r) => r.likes)) ?? 0) + (sum(list.map((r) => r.comments)) ?? 0) + (sum(list.map((r) => r.shares)) ?? 0);
    return {
      platform, posts: list.length, views, likes: sum(list.map((r) => r.likes)), shares: sum(list.map((r) => r.shares)),
      engagementRatePct: views > 0 ? Math.round((engaged / views) * 1000) / 10 : null,
    };
  });

  // One card per posting account: its platform numbers, and how views of posts from the last 7 days compare with
  // the 7 days before (null when either week has no counted posts, so a trend is never made up from nothing).
  const now = Date.now();
  const accountMap = new Map<string, PostRow[]>();
  for (const row of counted) {
    const key = `${row.platform}|${row.accountHandle}`;
    accountMap.set(key, [...(accountMap.get(key) ?? []), row]);
  }
  const weekViews = (list: PostRow[], weeksAgo: number) => {
    const inWeek = list.filter((r) => {
      const age = r.publishedAt ? now - Date.parse(r.publishedAt) : -1;
      return age >= weeksAgo * 7 * DAY && age < (weeksAgo + 1) * 7 * DAY;
    });
    return inWeek.length ? sum(inWeek.map((r) => r.views)) ?? 0 : null;
  };
  const accountBreakdown = [...accountMap.values()].map((list) => {
    const thisWeek = weekViews(list, 0);
    const lastWeek = weekViews(list, 1);
    return {
      platform: list[0]!.platform,
      accountHandle: list[0]!.accountHandle,
      posts: list.length,
      views: sum(list.map((r) => r.views)) ?? 0,
      likes: sum(list.map((r) => r.likes)),
      comments: sum(list.map((r) => r.comments)),
      weekChangePct: thisWeek !== null && lastWeek ? Math.round(((thisWeek - lastWeek) / lastWeek) * 100) : null,
    };
  }).sort((a, b) => b.views - a.views);

  // When each counted post went out and its views, so the browser can draw a posting-time grid in local time.
  const postTimes = counted
    .filter((row) => row.publishedAt)
    .slice(0, 2000)
    .map((row) => ({ publishedAt: row.publishedAt!, views: row.views ?? 0 }));

  // Numbers by the day each post went out (UTC), from platform numbers only.
  const byDay = new Map<string, { label: string; posts: number; views: number; likes: number; comments: number; shares: number }>();
  for (const row of counted) {
    const label = (row.publishedAt ?? '').slice(0, 10);
    if (!label) continue;
    const day = byDay.get(label) ?? { label, posts: 0, views: 0, likes: 0, comments: 0, shares: 0 };
    day.posts += 1; day.views += row.views ?? 0; day.likes += row.likes ?? 0;
    day.comments += row.comments ?? 0; day.shares += row.shares ?? 0;
    byDay.set(label, day);
  }
  const timeSeries = [...byDay.values()].sort((a, b) => a.label.localeCompare(b.label));

  // Platform numbers first (by views), then waiting posts, then sample rows.
  const order: Record<MetricSource, number> = { PLATFORM: 0, WAITING: 1, SAMPLE: 2 };
  const sorted = [...rows].sort((a, b) => order[a.source] - order[b.source] || (b.views ?? -1) - (a.views ?? -1));

  const thumbnails = new Map(published.map((post) => [post.id, post.clipJob.thumbnailKey]));

  // The newest counted posts, each against the account's usual at the same age.
  const newest = [...counted].filter((row) => row.publishedAt).sort((a, b) => b.publishedAt!.localeCompare(a.publishedAt!)).slice(0, RECENT_POSTS);
  // A private post has no viewers to compare: "100% below your usual" would blame the clip for it.
  const isPrivate = new Set(published.filter((post) => post.metricsError !== null && PRIVATE_NOTICES.includes(post.metricsError)).map((post) => post.id));
  const usual = await usualFor(prisma, workspaceId, newest.map((row) => row.postId).filter((id) => !isPrivate.has(id)));
  const recentPosts = newest.map((row) => ({
    postId: row.postId, clipId: row.clipId, title: row.title, platform: row.platform, accountHandle: row.accountHandle,
    publishedAt: row.publishedAt, views: row.views, thumbnailUrl: signedThumbnail(thumbnails.get(row.postId) ?? null),
    usual: usual.get(row.postId) ?? null, private: isPrivate.has(row.postId),
  }));

  const insights: { title: string; detail: string; category: string }[] = [];
  const bestPlatform = [...platformBreakdown].sort((a, b) => b.views - a.views)[0];
  if (bestPlatform && bestPlatform.views > 0) {
    insights.push({
      category: 'DISTRIBUTION',
      title: `${SOCIAL_PLATFORM_NAMES[bestPlatform.platform] ?? bestPlatform.platform} gets you the most views`,
      detail: `${bestPlatform.views.toLocaleString()} views from ${bestPlatform.posts} posted ${bestPlatform.posts === 1 ? 'clip' : 'clips'}` +
        (bestPlatform.engagementRatePct !== null ? `, with ${bestPlatform.engagementRatePct}% of viewers liking, commenting or sharing.` : '.'),
    });
  }
  const best = sorted[0];
  if (best && best.source === 'PLATFORM' && (best.views ?? 0) > 0) {
    insights.push({
      category: 'CONTENT_HOOK',
      title: `Top performing clip: "${best.title}"`,
      detail: `${(best.views ?? 0).toLocaleString()} views on ${best.accountHandle}. Try a similar opening and caption style for ${best.creatorName}.`,
    });
  }
  if (totalClips > 0) {
    const passRate = Math.round((compliantCount / totalClips) * 100);
    insights.push({
      category: 'COMPLIANCE',
      title: `${passRate}% of clips pass your brand rules`,
      detail: `${compliantCount} of ${totalClips} clips passed your brand rules. ${pendingCount} ${pendingCount === 1 ? 'is' : 'are'} waiting for your approval.`,
    });
  }
  if (!insights.length) {
    insights.push({
      category: 'GETTING_STARTED',
      title: posts.length ? 'No platform numbers yet' : 'Post your first clip to see how it performs',
      detail: posts.length
        ? 'Views and likes appear here once posts on connected accounts have been up for a day.'
        : 'Add a creator channel and connect a posting account. New clips, posts and their views will show up here.',
    });
  }

  const liveCount = counted.length;
  return {
    filters: query,
    filterOptions: options,
    scope: liveCount && sampleCount ? 'MIXED_TELEMETRY' : liveCount ? 'LIVE_PLATFORM_METRICS' : 'SANDBOX_SIMULATED_TELEMETRY',
    disclaimer: [
      'Totals count only numbers read from each platform, updated 1 and 3 days after posting and when you open this page (at most every 6 hours).',
      sampleCount ? `${sampleCount} test ${sampleCount === 1 ? 'post shows' : 'posts show'} sample numbers, which are not counted.` : '',
      'A dash means the platform does not report that number.',
    ].filter(Boolean).join(' '),
    totals: {
      detectedVideosCount,
      totalClips,
      compliantCount,
      compliancePassRate: totalClips ? Math.round((compliantCount / totalClips) * 100) : 0,
      approvedCount,
      approvalRate: totalClips ? Math.round((approvedCount / totalClips) * 100) : 0,
      pendingCount,
      failedCount,
      avgDurationMs,
      totalPosts: posts.length,
      publishedCount: published.length,
      publishSuccessRate: posts.length ? Math.round((published.length / posts.length) * 100) : 0,
      postsWithPlatformNumbers: liveCount,
      samplePostsCount: sampleCount,
      waitingForNumbersCount: waitingCount,
      /** Posts nobody can watch: private on the platform when their numbers were last read. */
      privateCount: isPrivate.size,
      totalViews: sum(counted.map((r) => r.views)),
      totalLikes: sum(counted.map((r) => r.likes)),
      totalComments: sum(counted.map((r) => r.comments)),
      totalShares: sum(counted.map((r) => r.shares)),
      avgViewPct: average(counted.map((r) => r.avgViewPct)),
      avgHookHoldPct: average(counted.map((r) => r.hookHoldPct)),
      avgWatchTimeSec: average(counted.map((r) => r.watchTimeAvgSec)),
      avgCompletionRatePct: average(counted.map((r) => r.completionRatePct)),
      clipsUsedThisPeriod: workspace?.clipsUsedThisPeriod ?? 0,
      monthlyClipLimit: workspace?.monthlyClipLimit ?? 10,
    },
    timeSeries,
    platformBreakdown,
    accountBreakdown,
    postTimes,
    recentPosts,
    topPosts: sorted.slice(0, 50).map((row) => ({ ...row, thumbnailUrl: signedThumbnail(thumbnails.get(row.postId) ?? null) })),
    insights,
    byCreator: creators.map((c) => ({
      id: c.id, displayName: c.displayName, handle: c.handle, platform: c.platform,
      clipsCount: c._count.clips, routesCount: c._count.routes, detectedVideosCount: c._count.channelVideos,
    })),
  };
}

const SOURCE_LABEL: Record<MetricSource, string> = {
  PLATFORM: 'Platform', SAMPLE: 'Test post (sample numbers left out)', WAITING: 'Waiting for platform numbers',
};

/** One row per published post. Empty cells mean not reported; test posts' sample numbers are left out. */
export async function analyticsCsv(prisma: PrismaClient, workspaceId: string, query: AnalyticsQuery) {
  const { posts } = await loadFiltered(prisma, workspaceId, query);
  const rows = posts.filter((p) => p.status.startsWith('PUBLISHED')).map(postRow)
    .sort((a, b) => (a.publishedAt ?? '').localeCompare(b.publishedAt ?? ''));
  const header = ['Posted (UTC)', 'Clip', 'Creator', 'Platform', 'Account', 'Views', 'Likes', 'Comments', 'Shares',
    'Average watch time (s)', 'Watched to the end (%)', 'Numbers from', 'Numbers checked (UTC)'];
  const lines = rows.map((row) => {
    const counted = row.source === 'PLATFORM';
    const value = (n: number | null) => (counted && n !== null ? n : '');
    return [row.publishedAt ?? '', row.title, row.creatorName, SOCIAL_PLATFORM_NAMES[row.platform] ?? row.platform, row.accountHandle,
      value(row.views), value(row.likes), value(row.comments), value(row.shares), value(row.watchTimeAvgSec), value(row.completionRatePct),
      SOURCE_LABEL[row.source], row.metricsCheckedAt ?? ''];
  });
  return [header, ...lines].map((line) => line.map(csvCell).join(',')).join('\r\n');
}
