import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { claimEngineEvents, completeEngineEvent, failEngineEvent } from '../engines/events.js';
import { schedulingPlatform } from '../engines/distribution/publish-clip.js';
import { BEING_MADE, cancelClip } from '../engines/editing/source-automation.js';
import type { RetentionStorage } from './media-retention.js';

/**
 * Deleting clips, and removing a creator with or without its clips, for good.
 *
 * Rows go at once. Their stored files are written down in the same transaction (a `media.deleted` event) and removed
 * right after, and again every hour until it worked, so a storage hiccup never leaves videos behind unnoticed.
 * Deleting a clip gives back no monthly clip: the count is what was made, not what was kept.
 */

const safe = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, '');
/** Every stored object of one clip starts with this. */
const clipFiles = (workspaceId: string, clipId: string) => `workspaces/${safe(workspaceId)}/clips/${safe(clipId)}.`;
/** What a deletion may ever remove: one clip's files or one creator's uploaded recordings, never a wider folder. */
const DELETABLE_PREFIX = /^workspaces\/[A-Za-z0-9_-]+\/(clips\/[A-Za-z0-9_-]+\.|sources\/[A-Za-z0-9_-]+\/)$/;
const PREFIXES_PER_EVENT = 50;
/** A render that was running when its clip went may still upload its file; look again after it must have ended. */
const AFTER_RENDER_MS = 60 * 60_000;

async function recordFiles(tx: Prisma.TransactionClient, workspaceId: string, subjectId: string, prefixes: string[], notBefore: Date | null = null) {
  for (let i = 0; i < prefixes.length; i += PREFIXES_PER_EVENT) {
    await tx.engineEvent.create({ data: {
      workspaceId, type: 'media.deleted', subjectId, leaseUntil: notBefore,
      payloadJson: JSON.stringify({ prefixes: prefixes.slice(i, i + PREFIXES_PER_EVENT) }),
    } });
  }
}

/** Removes the stored files of deleted clips. One failure is retried later and does not stop the others. */
export async function removeDeletedMedia(prisma: PrismaClient, storage: RetentionStorage, limit = 25) {
  let removed = 0;
  for (const event of await claimEngineEvents(prisma, ['media.deleted'], limit)) {
    try {
      const prefixes = Array.isArray(event.payload['prefixes']) ? event.payload['prefixes'] : [];
      for (const prefix of prefixes) {
        if (typeof prefix !== 'string' || !DELETABLE_PREFIX.test(prefix) || !prefix.startsWith(`workspaces/${safe(event.workspaceId)}/`)) continue;
        for (const object of await storage.list(prefix)) {
          await storage.delete(object.key);
          removed += 1;
        }
      }
      await completeEngineEvent(prisma, event.id);
    } catch (error) {
      await failEngineEvent(prisma, event, error);
      console.error('Deleted clip files could not be removed; will retry', event.subjectId, error instanceof Error ? error.message : error);
    }
  }
  return removed;
}

const POST_FIELDS = { status: true, directProvider: true, externalPostId: true, scheduledFor: true } as const;

type Result = { ok: true } | { ok: false; error: string };

/** Deletes one clip: not while it is being made, and not while a post of it is going out or held by a platform. */
export async function deleteClip(prisma: PrismaClient, workspaceId: string, clipId: string): Promise<Result & { title?: string }> {
  const clip = await prisma.clipJob.findFirst({
    where: { id: clipId, workspaceId },
    select: { id: true, title: true, executionStatus: true, publishPosts: { select: POST_FIELDS }, versions: { where: { renderStatus: { in: ['QUEUED', 'RUNNING'] } }, select: { id: true } } },
  });
  if (!clip) return { ok: false, error: 'That clip no longer exists.' };
  if (BEING_MADE.includes(clip.executionStatus)) return { ok: false, error: 'This clip is still being made.' };
  if (clip.versions.length) return { ok: false, error: 'A new version of this clip is still being made.' };
  if (clip.publishPosts.some((post) => post.status === 'PUBLISHING')) return { ok: false, error: 'This clip is being posted right now. Try again in a minute.' };
  if (clip.publishPosts.some((post) => schedulingPlatform(post))) {
    return { ok: false, error: 'This clip still has posts waiting to go out. Cancel them first.' };
  }
  const deleted = await prisma.$transaction(async (tx) => {
    // Its moment goes too, or it would come back as a suggestion to clip.
    await tx.highlight.deleteMany({ where: { clipId: clip.id, workspaceId } });
    const { count } = await tx.clipJob.deleteMany({
      where: { id: clip.id, workspaceId, executionStatus: { notIn: BEING_MADE }, publishPosts: { none: { status: 'PUBLISHING' } } },
    });
    if (!count) throw new ClipBusy();
    await recordFiles(tx, workspaceId, clip.id, [clipFiles(workspaceId, clip.id)]);
    return true;
  }).catch((error: unknown) => { if (error instanceof ClipBusy) return false; throw error; });
  return deleted ? { ok: true, title: clip.title } : { ok: false, error: 'This clip is in use right now. Try again in a minute.' };
}

class ClipBusy extends Error {}

export type RemoveCreatorResult = { ok: true; clipsDeleted: number; clipsKept: number } | { ok: false; error: string };

/**
 * Removes a creator from the workspace. Clips being made are stopped (and their monthly clips given back) either way.
 *
 * - `deleteClips`: its clips, recordings and their files go too.
 * - otherwise finished clips stay in the library under the creator's name. The creator's row stays behind them,
 *   hidden (`removedAt`), and adding the same channel again brings it back with those clips.
 */
export async function removeCreator(
  prisma: PrismaClient, creator: { id: string; workspaceId: string }, options: { deleteClips: boolean; actor: string }, now = new Date(),
): Promise<RemoveCreatorResult> {
  const { id, workspaceId } = creator;
  if (options.deleteClips) {
    const posts = await prisma.publishPost.findMany({
      where: { workspaceId, clipJob: { creatorId: id }, status: { in: ['PUBLISHING', 'SUBMITTED'] } }, select: POST_FIELDS,
    });
    if (posts.some((post) => post.status === 'PUBLISHING')) return { ok: false, error: 'A clip of this creator is being posted right now. Try again in a minute.' };
    if (posts.some((post) => schedulingPlatform(post, now))) {
      return { ok: false, error: 'Some of this creator\'s clips have posts waiting to go out. Cancel those first, or keep the clips.' };
    }
  }
  // Nothing new starts while the rest is stopped.
  await prisma.creatorAccount.update({ where: { id }, data: { autoMonitorEnabled: false, watchNewRecordings: false } });
  const making = await prisma.clipJob.findMany({ where: { creatorId: id, workspaceId, executionStatus: { in: BEING_MADE } } });
  for (const clip of making) await cancelClip(prisma, clip, options.actor);
  const running = making.filter((clip) => clip.executionStatus === 'RUNNING').map((clip) => clipFiles(workspaceId, clip.id));

  return prisma.$transaction(async (tx) => {
    const clips = await tx.clipJob.findMany({ where: { creatorId: id, workspaceId }, select: { id: true, executionStatus: true, outputMp4Path: true } });
    // Kept: clips someone could still watch or post. What never became a clip is not worth keeping.
    const kept = options.deleteClips ? [] : clips.filter((clip) => clip.executionStatus === 'COMPLETED' || clip.outputMp4Path);
    const keptIds = new Set(kept.map((clip) => clip.id));
    const files = clips.filter((clip) => !keptIds.has(clip.id)).map((clip) => clipFiles(workspaceId, clip.id));
    // The campaign that only holds this creator's own rules.
    await tx.campaign.deleteMany({ where: { workspaceId, defaultForCreatorId: id } });
    if (!kept.length) {
      await tx.creatorAccount.delete({ where: { id } });
      files.push(`workspaces/${safe(workspaceId)}/sources/${safe(id)}/`);
    } else {
      await tx.creatorRouteRule.deleteMany({ where: { creatorId: id } });
      await tx.campaignCreator.deleteMany({ where: { creatorId: id } });
      const going = { creatorId: id, workspaceId, NOT: { OR: [{ executionStatus: 'COMPLETED' }, { outputMp4Path: { not: null } }] } };
      await tx.clipJob.deleteMany({ where: going });
      // Recordings stay only while a kept clip came from them.
      await tx.channelVideo.deleteMany({ where: { creatorId: id, workspaceId, clips: { none: {} } } });
      await tx.creatorAccount.update({ where: { id }, data: { removedAt: now } });
    }
    await recordFiles(tx, workspaceId, id, files);
    if (running.length) await recordFiles(tx, workspaceId, `${id}:${randomUUID()}`, running, new Date(now.getTime() + AFTER_RENDER_MS));
    return { ok: true as const, clipsDeleted: files.length - (kept.length ? 0 : 1), clipsKept: kept.length };
  }, { timeout: 60_000 });
}
