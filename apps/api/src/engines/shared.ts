import type { PublishPost } from '@prisma/client';
import { MAX_SCHEDULE_AHEAD_DAYS } from '@clip-network/shared';

/**
 * Helpers and dependency types shared by more than one engine's routes. The functions themselves live
 * in `server.ts` (they close over the Fastify instance and Prisma client) and are passed in as `deps`.
 */

/** Social account fields safe to return to browsers: never the encrypted token. */
export const SAFE_SOCIAL_ACCOUNT = {
  select: {
    id: true, workspaceId: true, platform: true, accountName: true, accountHandle: true, avatarUrl: true, visibility: true,
    integrationMode: true, autoPublishApproved: true, timezone: true, createdAt: true, updatedAt: true,
    status: true, isDefault: true, lastPublishedAt: true, lastCheckedAt: true, permissionsJson: true,
  },
} as const;

export type LogAudit = (
  action: string,
  entityType: string,
  entityId: string,
  details: unknown,
  workspaceId?: string,
  userId?: string,
) => Promise<void>;

export type TrackConversion = (eventName: string, workspaceId?: string, metadata?: unknown) => Promise<void>;

/** Publishes one post now; null when the post does not exist in the workspace. */
export type ExecutePublishPost = (
  postId: string,
  workspaceId: string,
  userId?: string,
  sendTikTokDraft?: boolean,
) => Promise<PublishPost | null>;

/** Why a posting time cannot be used, or null. */
export function scheduleProblem(at: Date, now = Date.now()) {
  if (Number.isNaN(at.getTime())) return 'Pick a valid date and time.';
  if (at.getTime() < now - 60_000) return 'Pick a time in the future.';
  if (at.getTime() > now + MAX_SCHEDULE_AHEAD_DAYS * 86_400_000) return `Pick a time within ${MAX_SCHEDULE_AHEAD_DAYS} days.`;
  return null;
}
