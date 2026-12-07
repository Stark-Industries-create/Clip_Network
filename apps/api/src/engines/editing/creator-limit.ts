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
    const count = await tx.creatorAccount.count({ where: { workspaceId, platform: { not: UPLOADS } } });
    if (data.platform !== UPLOADS && count >= maxCreators) return null;
    return tx.creatorAccount.create({ data });
  });
}
