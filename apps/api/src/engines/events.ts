import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * Hand-off between the engines (docs/ARCHITECTURE.md §1.2). An engine records what happened; another
 * consumes it on its own schedule. Rows are claimed with a short lease, so several API or worker
 * processes can consume at once without handling an event twice, and a crashed consumer's claim
 * expires and is retried.
 */
export type EngineEventType =
  /** Editing engine: a clip finished rendering (or was created ready) and can be evaluated. */
  | 'clip.ready'
  /** Campaign engine: a campaign's rules, creators, dates or status changed; re-check its clips. */
  | 'campaign.rules_changed'
  /** Clips were deleted; their stored files (payload.prefixes) are still to be removed (services/clip-deletion.ts). */
  | 'media.deleted';

type Db = PrismaClient | Prisma.TransactionClient;

const LEASE_MS = 60_000;
const MAX_ATTEMPTS = 5;

export async function emitEngineEvent(
  db: Db,
  event: { workspaceId: string; type: EngineEventType; subjectId: string; payload?: Record<string, unknown> },
) {
  await db.engineEvent.create({
    data: {
      workspaceId: event.workspaceId, type: event.type, subjectId: event.subjectId,
      payloadJson: JSON.stringify(event.payload ?? {}),
    },
  });
}

export interface ClaimedEvent {
  id: string;
  workspaceId: string;
  type: EngineEventType;
  subjectId: string;
  payload: Record<string, unknown>;
  attempts: number;
}

/** Claims up to `limit` unprocessed events of the given types, oldest first. */
export async function claimEngineEvents(prisma: PrismaClient, types: EngineEventType[], limit = 25, now = new Date()) {
  const candidates = await prisma.engineEvent.findMany({
    where: {
      type: { in: types }, processedAt: null, attempts: { lt: MAX_ATTEMPTS },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
    },
    orderBy: { createdAt: 'asc' }, take: limit,
  });
  const claimed: ClaimedEvent[] = [];
  for (const event of candidates) {
    // Compare-and-set on the lease: only one consumer wins each event.
    const won = await prisma.engineEvent.updateMany({
      where: { id: event.id, processedAt: null, leaseUntil: event.leaseUntil },
      data: { leaseUntil: new Date(now.getTime() + LEASE_MS), attempts: { increment: 1 } },
    });
    if (!won.count) continue;
    claimed.push({
      id: event.id, workspaceId: event.workspaceId, type: event.type as EngineEventType, subjectId: event.subjectId,
      payload: JSON.parse(event.payloadJson) as Record<string, unknown>, attempts: event.attempts + 1,
    });
  }
  return claimed;
}

export async function completeEngineEvent(prisma: PrismaClient, id: string) {
  await prisma.engineEvent.update({ where: { id }, data: { processedAt: new Date(), leaseUntil: null, lastError: null } });
}

/** Releases a failed event for a later retry, backing off with each attempt. */
export async function failEngineEvent(prisma: PrismaClient, event: ClaimedEvent, error: unknown) {
  const backoffMs = Math.min(10 * 60_000, 15_000 * 2 ** (event.attempts - 1));
  await prisma.engineEvent.update({
    where: { id: event.id },
    data: {
      leaseUntil: new Date(Date.now() + backoffMs),
      lastError: (error instanceof Error ? error.message : String(error)).slice(0, 500),
    },
  });
}

/** Deletes processed events older than `days`, so the table stays small. */
export async function pruneEngineEvents(prisma: PrismaClient, days = 14) {
  const { count } = await prisma.engineEvent.deleteMany({
    where: { processedAt: { lt: new Date(Date.now() - days * 86_400_000) } },
  });
  return count;
}
