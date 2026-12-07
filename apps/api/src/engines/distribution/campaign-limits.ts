import type { Prisma, PrismaClient } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

/** Statuses that count as "posted" (or on its way) toward a campaign's daily limit. */
const COUNTED = ['PUBLISHING', 'SUBMITTED', 'PUBLISHED_LIVE', 'PUBLISHED_SANDBOX'];

/** Campaigns running at `at` that cover the creator. */
function activeCampaigns(db: Db, workspaceId: string, creatorId: string, at: Date) {
  return db.campaign.findMany({
    where: {
      workspaceId, status: 'ACTIVE', creators: { some: { creatorId } },
      AND: [
        { OR: [{ startsAt: null }, { startsAt: { lte: at } }] },
        { OR: [{ endsAt: null }, { endsAt: { gte: at } }] },
      ],
    },
    select: { id: true, name: true, targetPlatformsJson: true, maxPostsPerDay: true, creators: { select: { creatorId: true } } },
  });
}

/**
 * Platforms a creator's clips may post to under its campaigns: every campaign that names target platforms
 * must include the platform. Null means no campaign restricts it.
 */
export async function allowedPlatforms(db: Db, workspaceId: string, creatorId: string, at = new Date()) {
  let allowed: Set<string> | null = null;
  for (const campaign of await activeCampaigns(db, workspaceId, creatorId, at)) {
    const targets = JSON.parse(campaign.targetPlatformsJson) as string[];
    if (!targets.length) continue;
    allowed = allowed ? new Set([...(allowed as Set<string>)].filter((p: string) => targets.includes(p))) : new Set(targets);
  }
  return allowed;
}

/** Start of the UTC day containing `at`. Campaign daily limits count UTC days. */
export function utcDayStart(at: Date) {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
}

/**
 * Posts of the creator's clips that may still go out today under every campaign's daily limit (the smallest
 * remaining allowance), or null when no running campaign limits posts per day.
 */
export async function remainingDailySlots(db: Db, workspaceId: string, creatorId: string, now = new Date()): Promise<number | null> {
  const dayStart = utcDayStart(now);
  let remaining: number | null = null;
  for (const campaign of await activeCampaigns(db, workspaceId, creatorId, now)) {
    if (!campaign.maxPostsPerDay) continue;
    const posted = await db.publishPost.count({
      where: {
        workspaceId, status: { in: COUNTED },
        clipJob: { creatorId: { in: campaign.creators.map((c) => c.creatorId) } },
        OR: [{ publishedAt: { gte: dayStart } }, { publishedAt: null, updatedAt: { gte: dayStart } }],
      },
    });
    const left = Math.max(0, campaign.maxPostsPerDay - posted);
    remaining = remaining === null ? left : Math.min(remaining, left);
  }
  return remaining;
}

/**
 * Whether one more post of the creator's clips may go out today under every campaign's daily limit. When
 * not, says which campaign and when the next day starts, so the post can wait until then.
 */
export async function dailyLimitReached(db: Db, workspaceId: string, creatorId: string, now = new Date(), platform?: string) {
  const dayStart = utcDayStart(now);
  // The workspace's own pace (posts per platform per day), when one is set.
  if (platform) {
    const workspace = await db.workspace.findUnique({ where: { id: workspaceId }, select: { maxPostsPerDay: true } });
    if (workspace?.maxPostsPerDay) {
      const posted = await db.publishPost.count({
        where: {
          workspaceId, platform, status: { in: COUNTED },
          OR: [{ publishedAt: { gte: dayStart } }, { publishedAt: null, updatedAt: { gte: dayStart } }],
        },
      });
      if (posted >= workspace.maxPostsPerDay) return { campaign: null, limit: workspace.maxPostsPerDay, nextAt: new Date(dayStart.getTime() + 86_400_000) };
    }
  }
  for (const campaign of await activeCampaigns(db, workspaceId, creatorId, now)) {
    if (!campaign.maxPostsPerDay) continue;
    const posted = await db.publishPost.count({
      where: {
        workspaceId, status: { in: COUNTED },
        clipJob: { creatorId: { in: campaign.creators.map((c) => c.creatorId) } },
        OR: [{ publishedAt: { gte: dayStart } }, { publishedAt: null, updatedAt: { gte: dayStart } }],
      },
    });
    if (posted >= campaign.maxPostsPerDay) {
      return { campaign: campaign.name, limit: campaign.maxPostsPerDay, nextAt: new Date(dayStart.getTime() + 86_400_000) };
    }
  }
  return null;
}
