import type { PrismaClient } from '@prisma/client';

/**
 * The clip-making pause: a switch staff turn on (for a deploy, or when something looks wrong) so that workers start no
 * new recording check, clip or version. Work that already runs finishes, everything waiting keeps its place, and posts
 * go on. It is a second row of the posting switch's table (services/posting-pause.ts).
 *
 * Fails open: if the switch cannot be read, clips are made. Unlike a post, a clip made during a pause does no harm.
 */

export const CLIP_MAKING_PAUSE_ID = 'clip-making';

type PauseClient = Pick<PrismaClient, 'postingPause'>;

const CACHE_MS = 5_000;
let cached: { paused: boolean; at: number } | null = null;

/** Whether clip making is paused now. Read from the database at most every 5 s per process. */
export async function clipMakingPaused(prisma: PauseClient, now = Date.now()): Promise<boolean> {
  if (cached && now - cached.at < CACHE_MS) return cached.paused;
  try {
    const row = await prisma.postingPause.findUnique({ where: { id: CLIP_MAKING_PAUSE_ID }, select: { paused: true } });
    cached = { paused: row?.paused === true, at: now };
  } catch (error) {
    console.error('Clip-making pause could not be read; carrying on', error instanceof Error ? error.message : 'unknown');
    return false;
  }
  return cached.paused;
}

export async function clipMakingPauseState(prisma: PauseClient) {
  const row = await prisma.postingPause.findUnique({ where: { id: CLIP_MAKING_PAUSE_ID } });
  return { paused: row?.paused === true, reason: row?.reason ?? null, changedAt: row?.updatedAt ?? null };
}

export async function setClipMakingPause(prisma: PauseClient, paused: boolean, reason: string | null, userId: string) {
  const data = { paused, reason: paused ? reason : null, changedById: userId };
  await prisma.postingPause.upsert({ where: { id: CLIP_MAKING_PAUSE_ID }, create: { id: CLIP_MAKING_PAUSE_ID, ...data }, update: data });
  // This process sees the change at once; workers within CACHE_MS.
  cached = { paused, at: Date.now() };
}

/** Tests only: forget the cached value. */
export function resetClipMakingPauseCache() {
  cached = null;
}
