import type { Prisma, PrismaClient } from '@prisma/client';

/** The workspace's own "Uploads" creator is not a channel and never counts toward the plan's creators. */
const UPLOADS = 'UPLOAD';

/**
 * Creates a creator only while the workspace is under its plan's creator limit, as one step: the workspace row is
 * written first, which makes parallel adds wait for each other, so several requests at max-1 cannot all pass.
 * Returns null when the limit is reached.
 */
export async function createCreatorWithinPlan(prisma: PrismaClient, workspaceId: string, maxCreators: number,
  data: Prisma.CreatorAccountUncheckedCreateInput) {
  return prisma.$transaction(async (tx) => {
    await tx.workspace.update({ where: { id: workspaceId }, data: { updatedAt: new Date() } });
    const count = await tx.creatorAccount.count({ where: { workspaceId, platform: { not: UPLOADS }, removedAt: null } });
    if (data.platform !== UPLOADS && count >= maxCreators) return null;
    // Removed earlier with its clips kept: the same creator comes back, set up as asked now, with those clips.
    const removed = await tx.creatorAccount.findFirst({
      where: { workspaceId, platform: data.platform, handle: data.handle, removedAt: { not: null } }, select: { id: true },
    });
    if (removed) {
      return tx.creatorAccount.update({
        where: { id: removed.id },
        data: {
          autoMonitorEnabled: true, watchNewRecordings: true, ...data, removedAt: null, createdAt: new Date(),
          // Only broadcasts from now on: without a cursor the first scan marks where the channel stands.
          watchStartedAt: new Date(), discoveryCursor: null, lastPolledAt: null, sourceAccessError: null, sourceAccessCheckedAt: null,
        },
      });
    }
    return tx.creatorAccount.create({ data });
  });
}
