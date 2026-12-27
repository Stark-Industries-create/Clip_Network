import type { PrismaClient } from '@prisma/client';
import { frameSizeOf } from '@clip-network/shared';
import { PLATFORM_PUBLISHING_LIMITS, SOCIAL_PLATFORM_NAMES, validatePostForPlatform } from '../../integrations/publishing.js';
import { allowedPlatforms } from './campaign-limits.js';
import { repeatPosts, repeatWarning, type RepeatPost } from './repeat-posts.js';

/**
 * Where a clip can go, before anyone approves it: for every account its creator posts to (posting rules),
 * whether the clip can post there now and, when not, why. The same checks the publishing step makes
 * (rules score, signed-in account, campaign platforms, platform length limits), so a reviewer learns about
 * a blocked destination from the card instead of from a failed post.
 */

export type DestinationState = 'CAN_POST' | 'BLOCKED' | 'SCHEDULED' | 'POSTED' | 'FAILED' | 'CANCELLED';

export interface Destination {
  socialAccountId: string;
  platform: string;
  platformName: string;
  handle: string;
  state: DestinationState;
  /** Why it cannot post, or what went wrong. */
  reason: string | null;
  /** Something to know that does not stop the post. */
  warning: string | null;
}

export interface ClipDestinations {
  clipId: string;
  destinations: Destination[];
  /** Accounts the clip can still post to, or already has. */
  canPost: number;
  total: number;
  /** When the clip became reviewable, was approved, and first went live (null while not yet). */
  readyAt: string | null;
  approvedAt: string | null;
  firstPostedAt: string | null;
}

const POSTED = new Set(['PUBLISHING', 'SUBMITTED', 'PUBLISHED_LIVE', 'PUBLISHED_SANDBOX']);

export interface DestinationInput {
  clip: { compliancePassed: boolean; complianceScore: number; durationSec: number; outputFormat: string };
  route: { minComplianceScore: number };
  account: { id: string; platform: string; accountHandle: string; status: string; visibility?: string };
  post: { status: string; errorMessage: string | null } | null;
  /** Platforms the creator's campaigns allow; null when none restricts them. */
  allowed: ReadonlySet<string> | null;
}

/** One destination's state. Pure, so the rules can be tested without a database. */
export function destinationFor(input: DestinationInput): Destination {
  const { clip, route, account, post, allowed } = input;
  const platformName = SOCIAL_PLATFORM_NAMES[account.platform] ?? account.platform;
  const base = { socialAccountId: account.id, platform: account.platform, platformName, handle: account.accountHandle };
  const frame = frameSizeOf(clip.outputFormat);
  const hidden = account.platform === 'YOUTUBE_SHORTS' && account.visibility === 'private'
    ? 'Posts as private, so nobody sees it until you make it public. Change this in Accounts.' : null;
  const warning = hidden ?? (PLATFORM_PUBLISHING_LIMITS[account.platform]?.requiresVertical && frame.width > frame.height
    ? `Wide 16:9 video: ${platformName} may not show it as a short-form video.` : null);
  if (post && POSTED.has(post.status)) return { ...base, state: 'POSTED', reason: null, warning: null };
  if (post?.status === 'SCHEDULED') return { ...base, state: 'SCHEDULED', reason: null, warning };
  if (post?.status === 'CANCELLED') return { ...base, state: 'CANCELLED', reason: 'The post was cancelled.', warning: null };
  if (post?.status === 'FAILED') return { ...base, state: 'FAILED', reason: post.errorMessage ?? 'The post failed.', warning };
  if (post?.status === 'BLOCKED') return { ...base, state: 'BLOCKED', reason: post.errorMessage ?? 'A campaign check stopped this post.', warning };
  const reasons: string[] = [];
  if (!clip.compliancePassed) reasons.push('The clip failed the creator\'s rules check.');
  else if (clip.complianceScore < route.minComplianceScore) {
    reasons.push(`Brand-check score ${clip.complianceScore} is below this account's minimum of ${route.minComplianceScore}.`);
  }
  if (account.status === 'NEEDS_RECONNECT') reasons.push(`Sign in to ${platformName} again.`);
  if (allowed && !allowed.has(account.platform)) reasons.push(`A campaign keeps this creator's clips off ${platformName}.`);
  reasons.push(...validatePostForPlatform({ platform: account.platform, durationSec: clip.durationSec, captionText: '' }).errors);
  return reasons.length
    ? { ...base, state: 'BLOCKED', reason: reasons.join(' '), warning }
    : { ...base, state: 'CAN_POST', reason: null, warning };
}

/**
 * Adds a line to every account that would repeat the clip on a platform where another account has it or comes first
 * in this list. The first account of a platform stays clean: that is where the clip belongs.
 */
export function warnRepeats(destinations: readonly Destination[], repeats: readonly RepeatPost[]): Destination[] {
  const going = (d: Destination) => d.state === 'CAN_POST' || d.state === 'SCHEDULED';
  return destinations.map((d, index) => {
    if (!going(d)) return d;
    const others = repeats.filter((r) => r.platform === d.platform && r.socialAccountId !== d.socialAccountId);
    const live = others.filter((r) => r.live).map((r) => r.handle);
    const before = destinations.slice(0, index).filter((o) => going(o) && o.platform === d.platform).map((o) => o.handle);
    const line = live.length ? repeatWarning(d.platform, live, true) : repeatWarning(d.platform, before, false);
    return line ? { ...d, warning: [d.warning, line].filter(Boolean).join(' ') } : d;
  });
}

/** Destinations of up to 50 clips of one workspace; clips of other workspaces are left out. */
export async function clipDestinations(prisma: PrismaClient, workspaceId: string, clipIds: readonly string[]): Promise<ClipDestinations[]> {
  const clips = await prisma.clipJob.findMany({
    where: { workspaceId, id: { in: clipIds.slice(0, 50) } },
    select: {
      id: true, creatorId: true, compliancePassed: true, complianceScore: true, durationSec: true, outputFormat: true,
      completedAt: true, approvedAt: true, executionStatus: true,
      publishPosts: { select: { socialAccountId: true, status: true, errorMessage: true, publishedAt: true } },
      creator: {
        select: {
          routes: {
            where: { enabled: true },
            select: { minComplianceScore: true, socialAccount: { select: { id: true, platform: true, accountHandle: true, status: true, visibility: true } } },
          },
        },
      },
    },
  });
  const repeats = await repeatPosts(prisma, workspaceId, clips.map((clip) => clip.id));
  const allowedByCreator = new Map<string, ReadonlySet<string> | null>();
  const results: ClipDestinations[] = [];
  for (const clip of clips) {
    if (!allowedByCreator.has(clip.creatorId)) allowedByCreator.set(clip.creatorId, await allowedPlatforms(prisma, workspaceId, clip.creatorId));
    const allowed = allowedByCreator.get(clip.creatorId) ?? null;
    const destinations = warnRepeats(clip.creator.routes.map((route) => destinationFor({
      clip, route, account: route.socialAccount, allowed,
      post: clip.publishPosts.find((post) => post.socialAccountId === route.socialAccount.id) ?? null,
    })), repeats.get(clip.id) ?? []);
    const posted = clip.publishPosts.map((post) => post.publishedAt).filter((at): at is Date => at !== null).sort((a, b) => a.getTime() - b.getTime());
    results.push({
      clipId: clip.id, destinations,
      canPost: destinations.filter((d) => d.state === 'CAN_POST' || d.state === 'SCHEDULED' || d.state === 'POSTED').length,
      total: destinations.length,
      readyAt: clip.executionStatus === 'COMPLETED' ? clip.completedAt?.toISOString() ?? null : null,
      approvedAt: clip.approvedAt?.toISOString() ?? null,
      firstPostedAt: posted[0]?.toISOString() ?? null,
    });
  }
  return results;
}

/** Middle value of a list of minutes (null when empty), rounded to a tenth. */
export function medianMinutes(values: readonly number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
  return Math.round(value * 10) / 10;
}

const minutes = (from: Date, to: Date) => Math.max(0, (to.getTime() - from.getTime()) / 60_000);

/**
 * How fast each step went over the last 30 days, measured on its own (medians, in minutes): a recording
 * found to its first clip ready (the pipeline), a clip ready to approved (people), and approved to its
 * first post live (publishing). Each comes with how many it was measured on.
 */
export async function pipelineSpeed(prisma: PrismaClient, workspaceId: string, now = new Date()) {
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const [videos, clips] = await Promise.all([
    prisma.channelVideo.findMany({
      where: { workspaceId, firstClipReadyAt: { gte: since } }, select: { detectedAt: true, firstClipReadyAt: true }, take: 500,
    }),
    prisma.clipJob.findMany({
      where: { workspaceId, approvedAt: { gte: since }, completedAt: { not: null } },
      select: { completedAt: true, approvedAt: true, publishPosts: { where: { publishedAt: { not: null } }, select: { publishedAt: true } } },
      take: 1000,
    }),
  ]);
  const toFirstClip = videos.map((v) => minutes(v.detectedAt, v.firstClipReadyAt!));
  const toApproved = clips.map((c) => minutes(c.completedAt!, c.approvedAt!));
  const toPosted = clips.flatMap((c) => {
    const first = c.publishPosts.map((p) => p.publishedAt!.getTime()).sort((a, b) => a - b)[0];
    return first === undefined ? [] : [Math.max(0, (first - c.approvedAt!.getTime()) / 60_000)];
  });
  return {
    firstClipMinutes: medianMinutes(toFirstClip), firstClipCount: toFirstClip.length,
    approveMinutes: medianMinutes(toApproved), approveCount: toApproved.length,
    postMinutes: medianMinutes(toPosted), postCount: toPosted.length,
  };
}
