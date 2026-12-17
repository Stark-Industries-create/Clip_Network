/**
 * How often the calendar reads its posts again by itself, so a post that goes out (or fails) changes on screen when
 * it happens. Pure (no React), so the rule is tested on its own (calendar-refresh.test.ts).
 */

/** A post due this soon is watched closely, so the page shows it going out. */
const SOON_MS = 120_000;
/** A post this long past its time is held back by something (a posting pause, say), so it is watched slowly. */
const HELD_MS = 10 * 60_000;

export const FAST_MS = 5_000;
export const SLOW_MS = 30_000;

/** Milliseconds between reads, or null when nothing on the calendar can change without a person. */
export function refreshEvery(posts: readonly { status: string; scheduledFor: string | null }[], now = Date.now()): number | null {
  if (!posts.some((post) => ['SCHEDULED', 'PUBLISHING', 'SUBMITTED', 'AWAITING_APPROVAL'].includes(post.status))) return null;
  const close = posts.some((post) => {
    if (post.status === 'PUBLISHING') return true;
    if (post.status !== 'SCHEDULED' || !post.scheduledFor) return false;
    const due = new Date(post.scheduledFor).getTime() - now;
    return due < SOON_MS && due > -HELD_MS;
  });
  return close ? FAST_MS : SLOW_MS;
}
