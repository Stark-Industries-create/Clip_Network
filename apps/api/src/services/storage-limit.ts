import { statfs } from 'node:fs/promises';
import type { PrismaClient } from '@prisma/client';
import { effectivePlan } from '../billing-period.js';
import { listObjects, type S3StorageConfig, type StoredObject } from '../integrations/storage.js';

/**
 * How much video may be stored. Two limits:
 *
 * - each workspace has the storage of its plan (`storageGb`). A new upload that does not fit is refused. Clips are
 *   still made past it: they are paid for by the clip, and their number is limited already;
 * - the server's own disk. Under MIN_FREE_DISK_GB (10) uploads are refused, and under half of that the workers stop
 *   making clips too, so the disk never fills up and takes the database down with it.
 */
const GB = 1024 ** 3;

export function minFreeDiskBytes(env: NodeJS.ProcessEnv = process.env) {
  const raw = env['MIN_FREE_DISK_GB']?.trim();
  const value = raw ? Number(raw) : 10;
  return (Number.isFinite(value) && value >= 0 ? value : 10) * GB;
}

let measured: { at: number; free: number; total: number } | null = null;

/** Free and total bytes of the disk this process runs on. In Docker that is the server's disk. Null when unknown. */
export async function diskSpace(now = Date.now()): Promise<{ free: number; total: number } | null> {
  if (measured && now - measured.at < 30_000) return measured;
  try {
    const stats = await statfs('/');
    measured = { at: now, free: stats.bavail * stats.bsize, total: stats.blocks * stats.bsize };
    return measured;
  } catch {
    return null;
  }
}

type DiskReader = () => Promise<{ free: number; total: number } | null>;

export async function diskNearlyFull(read: DiskReader = diskSpace) {
  const disk = await read();
  return disk !== null && disk.free < minFreeDiskBytes();
}

/** So little left that making clips has to wait until some is freed. */
export async function diskTooFullForClips(read: DiskReader = diskSpace) {
  const disk = await read();
  return disk !== null && disk.free < minFreeDiskBytes() / 2;
}

export type StorageRefusal = { status: 402 | 503; body: { success: false; errorCode?: 'PLAN_LIMIT_REACHED'; error: string } };

/** Why this many more bytes cannot be stored for the workspace, or null when they can. */
export async function storageRefusal(
  prisma: PrismaClient, storage: S3StorageConfig, workspaceId: string, addBytes: number,
  deps: { list?: (config: S3StorageConfig, prefix: string) => Promise<StoredObject[]>; disk?: DiskReader } = {},
): Promise<StorageRefusal | null> {
  if (await diskNearlyFull(deps.disk)) {
    return { status: 503, body: { success: false, error: 'We cannot take new uploads right now. Try again later, or paste a YouTube, Twitch or Kick link.' } };
  }
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId }, select: { id: true, planTier: true, subscriptionStatus: true, createdAt: true },
  });
  const { plan } = await effectivePlan(prisma, workspace);
  let objects: StoredObject[];
  try {
    objects = await (deps.list ?? listObjects)(storage, `workspaces/${workspaceId.replace(/[^a-zA-Z0-9_-]/g, '')}/`);
  } catch (error) {
    console.error('Storage use could not be read', workspaceId, error instanceof Error ? error.message : error);
    return { status: 503, body: { success: false, error: 'Video storage is temporarily unavailable. Try again shortly.' } };
  }
  const used = objects.reduce((sum, object) => sum + object.size, 0);
  if (used + addBytes <= plan.storageGb * GB) return null;
  return { status: 402, body: {
    success: false, errorCode: 'PLAN_LIMIT_REACHED',
    error: `This file does not fit. You have used ${(used / GB).toFixed(1)} GB of the ${plan.storageGb} GB on ${plan.name}. Delete clips you no longer need, or upgrade.`,
  } };
}
