/**
 * Waits between asks while the exact frame is being made. Most frames are ready within a second or two, so the
 * first asks come quickly; after that the editor asks less often so an idle, paused editor does not keep the
 * server busy.
 */
const POLL_DELAYS_MS = [500, 750, 1000, 1500, 2000, 3000] as const;

/**
 * Stop asking after this much time spent asking with the page in view; the person can pause again to retry. Two
 * minutes, because a new trim length may need its part of the recording fetched first, which can take a minute or
 * more; a failed frame answers at once anyway.
 */
export const GIVE_UP_MS = 120_000;

/** The wait before ask number `poll` (counted from 0) after an answer said the frame is still being made. */
export function pollDelay(poll: number): number {
  return POLL_DELAYS_MS[Math.min(Math.max(0, poll), POLL_DELAYS_MS.length - 1)];
}
