import type { PrismaClient } from '@prisma/client';

/**
 * Who is using the app right now. Every signed-in browser request marks its person as seen, at most once a minute
 * per API process, and an open page asks the API something every minute. It is a table of its own so that marking
 * someone never touches the User or Session rows, which every request reads through a cache.
 */

/** Seen this recently counts as online: a few missed minutes (a sleeping phone, a deploy) do not flicker. */
export const ONLINE_WINDOW_MS = 5 * 60_000;
const MARK_EVERY_MS = 60_000;

const marked = new Map<string, number>();

/** Marks a person as seen. Never waits and never fails the request it came from. */
export function markSeen(prisma: PrismaClient, userId: string, now = Date.now()): void {
  if (now - (marked.get(userId) ?? 0) < MARK_EVERY_MS) return;
  if (marked.size > 50_000) marked.clear();
  marked.set(userId, now);
  const seenAt = new Date(now);
  void prisma.userPresence.upsert({ where: { userId }, create: { userId, seenAt }, update: { seenAt } })
    // Another API process marked the same person first, or the account was just deleted.
    .catch(() => undefined);
}

export const onlineSince = (now = new Date()) => new Date(now.getTime() - ONLINE_WINDOW_MS);

/** Signed-in people seen in the last five minutes, and how many of them are company staff. */
export async function onlineNow(prisma: PrismaClient, now = new Date()) {
  const seen = { seenAt: { gte: onlineSince(now) } };
  const [people, staff] = await Promise.all([
    prisma.userPresence.count({ where: seen }),
    prisma.userPresence.count({ where: { ...seen, user: { systemRole: 'SUPER_ADMIN' } } }),
  ]);
  return { people, staff };
}

/** Tests only: forget who was marked, so the next request writes again. */
export function resetPresence(): void { marked.clear(); }
