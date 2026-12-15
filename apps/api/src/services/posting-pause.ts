import type { PrismaClient } from '@prisma/client';

/**
 * The global posting pause: a switch staff turn on (for a deploy, or when something looks wrong) so that
 * nothing is sent to any social platform. Posts are held, never failed or dropped: a post that would have
 * gone out stays (or becomes) SCHEDULED and goes out when posting resumes.
 *
 * Fails closed: if the switch cannot be read, posting counts as paused.
 */

export const POSTING_PAUSE_ID = 'global';
export const PAUSED_MESSAGE = 'Posting is paused for a moment by Clip Network. This goes out as soon as it resumes.';
/** Shown (never saved) when a person asks to post something the pause does not hold for them, such as a retry. */
export const PAUSED_RETRY_MESSAGE = 'Posting is paused for a moment by Clip Network. Try again once it resumes.';

type PauseClient = Pick<PrismaClient, 'postingPause'>;

const CACHE_MS = 5_000;
let cached: { paused: boolean; at: number } | null = null;

/** Whether posting is paused now. Read from the database at most every 5 s per process. */
export async function postingPaused(prisma: PauseClient, now = Date.now()): Promise<boolean> {
  if (cached && now - cached.at < CACHE_MS) return cached.paused;
  try {
    const row = await prisma.postingPause.findUnique({ where: { id: POSTING_PAUSE_ID }, select: { paused: true } });
    cached = { paused: row?.paused === true, at: now };
  } catch (error) {
    console.error('Posting pause could not be read; holding posts', error instanceof Error ? error.message : 'unknown');
    // Not cached: the next call tries again.
    return true;
  }
  return cached.paused;
}

/** The switch with who changed it and why, for the admin console. */
export async function postingPauseState(prisma: PauseClient) {
  const row = await prisma.postingPause.findUnique({ where: { id: POSTING_PAUSE_ID } });
  return { paused: row?.paused === true, reason: row?.reason ?? null, changedById: row?.changedById ?? null, changedAt: row?.updatedAt ?? null };
}

export async function setPostingPause(prisma: PauseClient, paused: boolean, reason: string | null, userId: string) {
  const data = { paused, reason: paused ? reason : null, changedById: userId };
  await prisma.postingPause.upsert({ where: { id: POSTING_PAUSE_ID }, create: { id: POSTING_PAUSE_ID, ...data }, update: data });
  // This process sees the change at once; others within CACHE_MS.
  cached = { paused, at: Date.now() };
}

/** Tests only: forget the cached value. */
export function resetPostingPauseCache() {
  cached = null;
}
