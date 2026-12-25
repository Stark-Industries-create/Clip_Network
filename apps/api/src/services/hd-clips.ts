import type { Prisma, PrismaClient } from '@prisma/client';
import { SAAS_PLANS } from '@clip-network/shared';
import { getUtcBillingMonthStart, planOf } from '../billing-period.js';

/**
 * Free has a few clips a month in full HD with no watermark (SAAS_PLANS.FREE.hdClips); the rest play, download and post
 * in standard quality with the Clip Network mark on them. The HD file is never signed for a clip that has not used one of them, so there is no link to copy: the
 * player, share and approval pages all get the standard file.
 *
 * A render on such a plan stores both files side by side, `<id>.hd.mp4` and `<id>.sd.mp4`. A clip without the pair
 * (made on a paid plan, or before this limit) stays in HD for good.
 */
const HD_SUFFIX = '.hd.mp4';

/** Height and width limit of a standard-quality file: 540 px on the short side. */
export const STANDARD_SHORT_SIDE = 540;

export const standardKeyOf = (key: string) => (key.endsWith(HD_SUFFIX) ? `${key.slice(0, -HD_SUFFIX.length)}.sd.mp4` : null);

type Db = PrismaClient | Prisma.TransactionClient;
type ClipQuality = { id: string; workspaceId: string; hdAt: Date | null };

/** ffmpeg arguments that turn `input` into the standard file: scaled down, with the mark in the top left corner. */
export const standardFileArgs = (input: string, watermark: string, output: string) => ['-hide_banner', '-loglevel', 'error', '-y',
  '-i', input, '-i', watermark, '-filter_complex',
  `[0:v]scale='if(gt(iw,ih),-2,${STANDARD_SHORT_SIDE})':'if(gt(iw,ih),${STANDARD_SHORT_SIDE},-2)'[v];[v][1:v]overlay=14:H*0.028[o]`,
  '-map', '[o]', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', output];

/** The file this clip may be played, saved or posted from now, and whether it is the HD one. */
export async function clipFile(db: Db, clip: ClipQuality, key: string): Promise<{ key: string; hd: boolean }> {
  const standard = standardKeyOf(key);
  if (!standard || clip.hdAt || (await planOf(db, clip.workspaceId)).hdClips === null) return { key, hd: true };
  return { key: standard, hd: false };
}

export interface HdStanding { limit: number | null; left: number | null }

/** How many HD clips are left this month; nulls when the plan has no limit. */
export async function hdStanding(db: Db, workspaceId: string, now = new Date()): Promise<HdStanding> {
  const limit = (await planOf(db, workspaceId, now)).hdClips;
  if (limit === null) return { limit: null, left: null };
  const workspace = await db.workspace.findUnique({ where: { id: workspaceId }, select: { hdClipsUsed: true, periodResetAt: true } });
  // Counts from a month that has ended are cleared on the next visit; until then they do not count.
  const used = workspace && workspace.periodResetAt >= getUtcBillingMonthStart(now) ? workspace.hdClipsUsed : 0;
  return { limit, left: Math.max(0, limit - used) };
}

/**
 * Unlocks one clip in HD for good, using one of the month's HD clips. A clip that is HD already costs nothing.
 * Safe when two requests come at once: the clip is claimed first, then the workspace's count (compare-and-set).
 * Call it after ensureCurrentBillingPeriod, so last month's count is cleared.
 */
export async function unlockHd(prisma: PrismaClient, clip: ClipQuality & { outputMp4Path: string | null }, now = new Date()): Promise<boolean> {
  if (!clip.outputMp4Path || (await clipFile(prisma, clip, clip.outputMp4Path)).hd) return true;
  const limit = (await planOf(prisma, clip.workspaceId, now)).hdClips ?? SAAS_PLANS.FREE.hdClips!;
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.clipJob.updateMany({ where: { id: clip.id, hdAt: null }, data: { hdAt: now } });
    if (!claimed.count) return true;
    const counted = await tx.workspace.updateMany({ where: { id: clip.workspaceId, hdClipsUsed: { lt: limit } }, data: { hdClipsUsed: { increment: 1 } } });
    if (counted.count) return true;
    await tx.clipJob.update({ where: { id: clip.id }, data: { hdAt: null } });
    return false;
  });
}
