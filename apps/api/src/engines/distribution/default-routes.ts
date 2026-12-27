import type { PrismaClient } from '@prisma/client';

/**
 * Posting rules made for the user when there is only one sensible answer, so a new workspace does not have
 * to find the Posting rules page before anything posts:
 * - an account connected while the workspace has exactly one creator posts that creator's clips;
 * - a creator added while no creator has any posting rule yet (first-time setup) posts to one account of each platform.
 * A second account of the same platform gets no rule: every clip would go out twice there, and only a person can say
 * that is wanted.
 * Anything else (an agency with several creators and accounts) is left for the person to choose, because
 * guessing would post one creator's clips to another creator's pages. Rules made here use the same
 * defaults as the Posting rules page and never post clips that already exist.
 */

export const DEFAULT_ROUTE = { minComplianceScore: 75, captionTemplate: '{hook} {tags}', hashtags: [] as string[] };

/** Rules for a newly connected account; returns how many were made. */
export async function linkNewAccount(prisma: PrismaClient, workspaceId: string, socialAccountId: string) {
  const creators = await prisma.creatorAccount.findMany({ where: { workspaceId, removedAt: null }, select: { id: true }, take: 2 });
  if (creators.length !== 1) return 0;
  return createMissing(prisma, workspaceId, [[creators[0]!.id, socialAccountId]]);
}

/** Rules for a newly added creator; returns how many were made. */
export async function linkNewCreator(prisma: PrismaClient, workspaceId: string, creatorId: string) {
  const otherRules = await prisma.creatorRouteRule.count({ where: { workspaceId, creatorId: { not: creatorId } } });
  if (otherRules > 0) return 0;
  const accounts = await prisma.socialAccount.findMany({ where: { workspaceId }, select: { id: true }, orderBy: { createdAt: 'asc' } });
  return createMissing(prisma, workspaceId, accounts.map((account) => [creatorId, account.id] as [string, string]));
}

async function createMissing(prisma: PrismaClient, workspaceId: string, pairs: readonly [string, string][]) {
  let made = 0;
  for (const [creatorId, socialAccountId] of pairs) {
    const exists = await prisma.creatorRouteRule.findUnique({ where: { creatorId_socialAccountId: { creatorId, socialAccountId } }, select: { id: true } });
    if (exists) continue;
    const account = await prisma.socialAccount.findFirst({ where: { id: socialAccountId, workspaceId }, select: { platform: true } });
    if (!account || await prisma.creatorRouteRule.count({ where: { workspaceId, creatorId, socialAccount: { platform: account.platform } } })) continue;
    try {
      await prisma.creatorRouteRule.create({
        data: {
          workspaceId, creatorId, socialAccountId, minComplianceScore: DEFAULT_ROUTE.minComplianceScore,
          captionTemplate: DEFAULT_ROUTE.captionTemplate, hashtagsJson: JSON.stringify(DEFAULT_ROUTE.hashtags), enabled: true,
        },
      });
      made += 1;
    } catch (error) {
      // Made at the same moment by another request (unique pair): nothing to add.
      if ((error as { code?: string }).code !== 'P2002') throw error;
    }
  }
  return made;
}

/** Whether accounts connected now should post on their own: Autopilot is on for the workspace. */
export function autopilotOn(workspace: { autoPublishEnabled: boolean; autoApproveAfterHours: number | null }) {
  return workspace.autoPublishEnabled && workspace.autoApproveAfterHours !== null;
}
