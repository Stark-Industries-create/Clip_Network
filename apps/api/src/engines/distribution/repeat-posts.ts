import type { PrismaClient } from '@prisma/client';

/**
 * The same clip on several accounts of one platform. YouTube's spam policy covers repetitive content, also across a
 * network of channels (support.google.com/youtube/answer/2801973), so people hear about a repeat before they post it.
 * One clip on YouTube and on TikTok is not a repeat. Nothing here stops a post: a person decides.
 */

export interface RepeatPost {
  socialAccountId: string;
  platform: string;
  handle: string;
  /** Out already, or handed to the platform; otherwise it is only planned. */
  live: boolean;
}

const LIVE = ['PUBLISHING', 'SUBMITTED', 'PUBLISHED_LIVE', 'PUBLISHED_SANDBOX'];
/** A post of this very clip that is still being prepared counts as planned too. */
const PLANNED = ['SCHEDULED', 'AWAITING_APPROVAL'];

type Span = { startSec: number; endSec: number };

/** Whether two parts of one recording are the same moment: they share over half of the shorter one. */
export function sameMoment(a: Span, b: Span) {
  const shared = Math.min(a.endSec, b.endSec) - Math.max(a.startSec, b.startSec);
  return shared > 0 && shared / Math.max(0.1, Math.min(a.endSec - a.startSec, b.endSec - b.startSec)) > 0.5;
}

/**
 * For each clip (up to 50 of one workspace), the accounts that already have it or will get it: its own posts, and
 * live or scheduled posts of other clips of the same moment, also when the recording was added under two creators.
 */
export async function repeatPosts(prisma: PrismaClient, workspaceId: string, clipIds: readonly string[]): Promise<Map<string, RepeatPost[]>> {
  const post = { select: { socialAccountId: true, platform: true, status: true, socialAccount: { select: { accountHandle: true } } } } as const;
  const clips = await prisma.clipJob.findMany({
    where: { workspaceId, id: { in: clipIds.slice(0, 50) } },
    select: {
      id: true, startSec: true, endSec: true, sourceVideo: { select: { externalVideoId: true } },
      publishPosts: { ...post, where: { status: { in: [...LIVE, ...PLANNED] } } },
    },
  });
  const videoIds = [...new Set(clips.flatMap((clip) => clip.sourceVideo?.externalVideoId ?? []))];
  const others = videoIds.length ? await prisma.clipJob.findMany({
    where: {
      workspaceId, sourceVideo: { externalVideoId: { in: videoIds } },
      publishPosts: { some: { status: { in: [...LIVE, 'SCHEDULED'] } } },
    },
    select: {
      id: true, startSec: true, endSec: true, sourceVideo: { select: { externalVideoId: true } },
      publishPosts: { ...post, where: { status: { in: [...LIVE, 'SCHEDULED'] } } },
    },
    orderBy: { createdAt: 'desc' }, take: 2000,
  }) : [];
  return new Map(clips.map((clip) => {
    const same = others.filter((other) => other.id !== clip.id
      && other.sourceVideo?.externalVideoId === clip.sourceVideo?.externalVideoId && sameMoment(clip, other));
    const byAccount = new Map<string, RepeatPost>();
    for (const found of [...clip.publishPosts, ...same.flatMap((other) => other.publishPosts)]) {
      const live = LIVE.includes(found.status) || (byAccount.get(found.socialAccountId)?.live ?? false);
      byAccount.set(found.socialAccountId, { socialAccountId: found.socialAccountId, platform: found.platform, handle: found.socialAccount.accountHandle, live });
    }
    return [clip.id, [...byAccount.values()]];
  }));
}

/** The line a reviewer reads beside an account that would repeat a clip, or null. */
export function repeatWarning(platform: string, handles: readonly string[], live: boolean) {
  if (!handles.length) return null;
  const where = handles.length === 1 ? handles[0]! : `${handles[0]} and ${handles.length - 1} more`;
  const said = live ? `The same clip is already on ${where}.` : `The same clip also goes to ${where}.`;
  return platform === 'YOUTUBE_SHORTS' ? `${said} YouTube can count repeats across channels as spam.` : said;
}
