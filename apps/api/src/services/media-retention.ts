import { standardKeyOf } from './hd-clips.js';
import type { PrismaClient } from '@prisma/client';
import { SAAS_PLANS } from '@clip-network/shared';
import { deleteObject, listObjects, type S3StorageConfig, type StoredObject } from '../integrations/storage.js';
import { diskNearlyFull, diskSpace } from './storage-limit.js';
import { removeDeletedMedia } from './clip-deletion.js';

/**
 * Media retention: storage otherwise only shrinks when a workspace is deleted. Once a day an upkeep worker
 * deletes stored files nobody needs any more:
 *
 * - rejected clips, 30 days after they were last changed (rejected);
 * - superseded clip versions, 30 days after they were made (the current version and any version that was
 *   posted are kept);
 * - downloaded recording sections (`shared/sections/.../<from>-<to>.mp4`) and intermediate analysis files
 *   (`shared/recordings/.../windows/*.json`, `progress.json`), 7 days after they were written. Both are caches:
 *   a later render downloads the section again. Transcripts are kept (edits and regenerations read them);
 * - clips of workspaces on the Free plan that were never approved, 90 days after they were made.
 * - uploaded originals (`workspaces/<id>/sources/.../source.mp4`), 30 days after they were stored or their clips last
 *   changed. The clips and the transcript stay; making more clips from it then needs the video again.
 *
 * Clips with a post that went out are never touched. A clip whose files are removed keeps its row (title,
 * transcript, scores) with no video and an error message starting with MEDIA_REMOVED_PREFIX, so the app shows
 * "media removed" instead of a broken player. Every pass is idempotent (a missing object counts as gone) and
 * batched; whatever does not fit in one pass is picked up by the next.
 *
 * Day counts: MEDIA_RETENTION_REJECTED_DAYS, MEDIA_RETENTION_SUPERSEDED_DAYS, MEDIA_RETENTION_SOURCE_DAYS,
 * MEDIA_RETENTION_FREE_UNAPPROVED_DAYS, MEDIA_RETENTION_UPLOAD_DAYS. 0 switches that category off.
 */

export const MEDIA_REMOVED_PREFIX = 'Media removed';
const DAY = 86_400_000;
/** Posts that reached a platform: their clip (and the version they used) is kept. */
const POSTED_STATUSES = ['SUBMITTED', 'PUBLISHED_SANDBOX', 'PUBLISHED_LIVE'];
const CURSOR_KEY = 'media-retention';

/** Also said beside the upload button and in the privacy policy. */
export const UPLOAD_KEPT_DAYS = 30;
/** Uploads from before this rule was announced get the full 30 days as well: none is removed before this day. */
export const UPLOADS_REMOVED_FROM = new Date('2027-01-25T00:00:00Z');

export interface RetentionDays { rejected: number; superseded: number; sources: number; freeUnapproved: number; uploads: number }
export const DEFAULT_RETENTION_DAYS: RetentionDays = { rejected: 30, superseded: 30, sources: 7, freeUnapproved: 90, uploads: UPLOAD_KEPT_DAYS };

export function retentionDaysFromEnv(env: NodeJS.ProcessEnv = process.env): RetentionDays {
  const read = (name: string, fallback: number) => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
  };
  return {
    rejected: read('MEDIA_RETENTION_REJECTED_DAYS', DEFAULT_RETENTION_DAYS.rejected),
    superseded: read('MEDIA_RETENTION_SUPERSEDED_DAYS', DEFAULT_RETENTION_DAYS.superseded),
    sources: read('MEDIA_RETENTION_SOURCE_DAYS', DEFAULT_RETENTION_DAYS.sources),
    freeUnapproved: read('MEDIA_RETENTION_FREE_UNAPPROVED_DAYS', DEFAULT_RETENTION_DAYS.freeUnapproved),
    uploads: read('MEDIA_RETENTION_UPLOAD_DAYS', DEFAULT_RETENTION_DAYS.uploads),
  };
}

/** The storage operations retention needs; S3 in production, in memory in tests. */
export interface RetentionStorage {
  list(prefix: string): Promise<StoredObject[]>;
  delete(key: string): Promise<void>;
}

export function s3RetentionStorage(config: S3StorageConfig, fetcher: typeof fetch = fetch): RetentionStorage {
  return {
    list: (prefix) => listObjects(config, prefix, fetcher),
    delete: (key) => deleteObject(config, key, fetcher),
  };
}

export interface RetentionOptions {
  now?: Date;
  days?: RetentionDays;
  /** Clips (and, separately, versions) handled per category per pass. */
  batchSize?: number;
  /** Cached source objects deleted per pass. */
  maxSourceObjects?: number;
  log?: (event: Record<string, unknown>) => void;
}

export interface RetentionResult {
  rejectedClips: number;
  supersededVersions: number;
  freeClips: number;
  sourceObjects: number;
  uploadObjects: number;
  objectsDeleted: number;
  bytesFreed: number;
  failed: number;
  /** True when a category had more than one batch: run again soon instead of in a day. */
  more: boolean;
}

/** Every stored object of one clip: its videos, stills, editor frames and a hand-uploaded source share this prefix. */
function clipPrefix(workspaceId: string, clipId: string) {
  return `workspaces/${workspaceId.replace(/[^a-zA-Z0-9_-]/g, '')}/clips/${clipId.replace(/[^a-zA-Z0-9_-]/g, '')}.`;
}

function removedMessage(reason: string, now: Date) {
  return `${MEDIA_REMOVED_PREFIX} on ${now.toISOString().slice(0, 10)}: ${reason}`;
}

type ClipCategory = 'REJECTED' | 'FREE_UNAPPROVED';

/** One pass over every category. One failure does not stop the others. */
export async function runMediaRetentionPass(prisma: PrismaClient, storage: RetentionStorage, options: RetentionOptions = {}): Promise<RetentionResult> {
  const now = options.now ?? new Date();
  const days = options.days ?? retentionDaysFromEnv();
  const batchSize = options.batchSize ?? 200;
  const log = options.log ?? (() => undefined);
  const result: RetentionResult = { rejectedClips: 0, supersededVersions: 0, freeClips: 0, sourceObjects: 0, uploadObjects: 0, objectsDeleted: 0, bytesFreed: 0, failed: 0, more: false };
  const removedClipIds: Record<ClipCategory, string[]> = { REJECTED: [], FREE_UNAPPROVED: [] };

  /** Deletes every object of a clip, then clears its media fields, unless the clip changed meanwhile. */
  async function removeClip(clip: { id: string; workspaceId: string; outputMp4Path: string | null; approvalStatus: string }, category: ClipCategory, reason: string) {
    const prefix = clipPrefix(clip.workspaceId, clip.id);
    const objects = await storage.list(prefix);
    for (const object of objects) {
      await storage.delete(object.key);
      result.objectsDeleted += 1;
      result.bytesFreed += object.size;
    }
    // Only if the clip is still as it was read (not approved or re-rendered meanwhile).
    const marked = await prisma.$transaction(async (tx) => {
      const updated = await tx.clipJob.updateMany({
        where: { id: clip.id, approvalStatus: clip.approvalStatus, outputMp4Path: clip.outputMp4Path },
        data: { outputMp4Path: null, thumbnailKey: null, errorMessage: removedMessage(reason, now) },
      });
      if (!updated.count) return false;
      await tx.clipVersion.updateMany({ where: { clipId: clip.id }, data: { outputKey: null, thumbnailKey: null } });
      await tx.editorFrame.deleteMany({ where: { clipId: clip.id } });
      return true;
    });
    if (marked) removedClipIds[category].push(clip.id);
    return marked;
  }

  const notPosted = { publishPosts: { none: { status: { in: POSTED_STATUSES } } } };
  const hasMedia = [{ outputMp4Path: { not: null } }, { thumbnailKey: { not: null } }, { versions: { some: { outputKey: { not: null } } } }];
  const clipSelect = { id: true, workspaceId: true, outputMp4Path: true, approvalStatus: true } as const;

  // 1. Rejected clips.
  if (days.rejected > 0) {
    const clips = await prisma.clipJob.findMany({
      where: { approvalStatus: 'REJECTED', updatedAt: { lt: new Date(now.getTime() - days.rejected * DAY) }, OR: hasMedia, ...notPosted },
      select: clipSelect, orderBy: { updatedAt: 'asc' }, take: batchSize + 1,
    });
    if (clips.length > batchSize) result.more = true;
    for (const clip of clips.slice(0, batchSize)) {
      try {
        if (await removeClip(clip, 'REJECTED', `rejected clips are kept for ${days.rejected} days`)) result.rejectedClips += 1;
      } catch (error) {
        result.failed += 1;
        console.error('Media retention: could not remove a rejected clip; will retry', clip.id, error instanceof Error ? error.message : error);
      }
    }
  }

  // 2. Clips of Free workspaces that were never approved.
  if (days.freeUnapproved > 0) {
    const clips = await prisma.clipJob.findMany({
      where: {
        workspace: { planTier: SAAS_PLANS.FREE.id }, approvedAt: null, approvalStatus: { not: 'APPROVED' },
        executionStatus: { notIn: ['QUEUED', 'RUNNING'] },
        createdAt: { lt: new Date(now.getTime() - days.freeUnapproved * DAY) }, OR: hasMedia, ...notPosted,
      },
      select: clipSelect, orderBy: { createdAt: 'asc' }, take: batchSize + 1,
    });
    if (clips.length > batchSize) result.more = true;
    for (const clip of clips.slice(0, batchSize)) {
      try {
        if (await removeClip(clip, 'FREE_UNAPPROVED', `clips never approved on the Free plan are kept for ${days.freeUnapproved} days`)) result.freeClips += 1;
      } catch (error) {
        result.failed += 1;
        console.error('Media retention: could not remove an unapproved Free clip; will retry', clip.id, error instanceof Error ? error.message : error);
      }
    }
  }

  // 3. Superseded versions: not the clip's current one, not posted, older than the limit.
  const removedVersions: string[] = [];
  if (days.superseded > 0) {
    // Current versions match the same filter forever (a column cannot be compared with another in this
    // query), so the scan resumes where the last pass stopped instead of starting over at the oldest row.
    const scanKey = `${CURSOR_KEY}:versions`;
    let after = (await prisma.upkeepCursor.findUnique({ where: { key: scanKey }, select: { at: true } }))?.at ?? new Date(0);
    const cutoff = new Date(now.getTime() - days.superseded * DAY);
    let removed = 0;
    for (let page = 0; page < 20 && removed < batchSize; page += 1) {
      const versions = await prisma.clipVersion.findMany({
        where: { outputKey: { not: null }, renderStatus: 'COMPLETED', createdAt: { gt: after, lt: cutoff } },
        select: {
          id: true, clipId: true, workspaceId: true, version: true, outputKey: true, thumbnailKey: true, createdAt: true,
          clip: { select: { currentVersion: true, outputMp4Path: true, thumbnailKey: true } },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: batchSize,
      });
      // The end of the table: start from the oldest row again next time.
      after = versions.length < batchSize ? new Date(0) : versions.at(-1)!.createdAt;
      const candidates = versions.filter((v) => v.version !== v.clip.currentVersion && v.outputKey !== v.clip.outputMp4Path);
      const posts = candidates.length ? await prisma.publishPost.findMany({
        where: { clipJobId: { in: [...new Set(candidates.map((v) => v.clipId))] }, status: { in: POSTED_STATUSES } },
        select: { clipJobId: true, clipVersion: true },
      }) : [];
      const posted = new Set(posts.map((post) => `${post.clipJobId}:${post.clipVersion}`));
      // A post from before versions were recorded on posts: which version went out is unknown, so keep them all.
      const unknownVersion = new Set(posts.filter((post) => post.clipVersion === null).map((post) => post.clipJobId));
      const due = candidates.filter((v) => !posted.has(`${v.clipId}:${v.version}`) && !unknownVersion.has(v.clipId));
      for (const version of due) {
        try {
          const prefix = clipPrefix(version.workspaceId, version.clipId);
          // Only this clip's own files, and never what the clip itself still shows.
          const keys = [version.outputKey, version.outputKey && standardKeyOf(version.outputKey), version.thumbnailKey].filter((key): key is string =>
            !!key && key.startsWith(prefix) && key !== version.clip.outputMp4Path && key !== version.clip.thumbnailKey);
          for (const key of keys) {
            await storage.delete(key);
            result.objectsDeleted += 1;
          }
          const marked = await prisma.clipVersion.updateMany({
            where: { id: version.id, outputKey: version.outputKey },
            data: { outputKey: null, thumbnailKey: null, errorMessage: removedMessage(`older versions are kept for ${days.superseded} days`, now) },
          });
          if (marked.count) {
            result.supersededVersions += 1;
            removed += 1;
            removedVersions.push(`${version.clipId}:v${version.version}`);
          }
        } catch (error) {
          result.failed += 1;
          console.error('Media retention: could not remove an old clip version; will retry', version.id, error instanceof Error ? error.message : error);
        }
      }
      if (after.getTime() === 0) break;
    }
    // Rows left to look at: run again soon.
    if (after.getTime() !== 0) result.more = true;
    await prisma.upkeepCursor.upsert({ where: { key: scanKey }, create: { key: scanKey, at: after }, update: { at: after } });
  }

  // 4. Cached recording sections and intermediate analysis files.
  if (days.sources > 0) {
    const cutoff = now.getTime() - days.sources * DAY;
    const maxObjects = options.maxSourceObjects ?? 2_000;
    const expired = (object: StoredObject) => object.lastModified.getTime() < cutoff;
    try {
      const sections = (await storage.list('shared/sections/')).filter((o) => /\/\d+-\d+\.mp4$/.test(o.key) && expired(o));
      const analysis = (await storage.list('shared/recordings/')).filter((o) => /\/(windows\/\d+\.json|progress\.json)$/.test(o.key) && expired(o));
      const due = [...sections, ...analysis];
      if (due.length > maxObjects) result.more = true;
      for (const object of due.slice(0, maxObjects)) {
        await storage.delete(object.key);
        result.sourceObjects += 1;
        result.objectsDeleted += 1;
        result.bytesFreed += object.size;
      }
    } catch (error) {
      result.failed += 1;
      console.error('Media retention: cached sources could not be cleaned; will retry', error instanceof Error ? error.message : error);
    }
  }

  // 5. Uploaded originals.
  if (days.uploads > 0 && now >= UPLOADS_REMOVED_FROM) {
    const cutoff = new Date(now.getTime() - days.uploads * DAY);
    const owners = await prisma.creatorAccount.findMany({
      where: { channelVideos: { some: { detectedAt: { lt: cutoff } } }, OR: [{ platform: 'UPLOAD' }, { clips: { some: { automationSourceKey: { startsWith: 'workspaces/' } } } }] },
      select: { id: true, workspaceId: true },
    });
    for (const owner of owners) {
      try {
        const folder = `workspaces/${owner.workspaceId.replace(/[^a-zA-Z0-9_-]/g, '')}/sources/${owner.id}/`;
        const old = (await storage.list(folder)).filter((o) => o.key.endsWith('/source.mp4') && o.lastModified < cutoff);
        if (!old.length) continue;
        const idOf = (key: string) => key.slice(folder.length).split('/')[0]!;
        // Still needed: being read or clipped now, moments still waiting to be picked, or somebody worked on one of its clips lately.
        const needed = new Set((await prisma.channelVideo.findMany({
          where: { id: { in: [...new Set(old.map((o) => idOf(o.key)))] }, OR: [
            { detectionStatus: { notIn: ['CLIPPED', 'SKIPPED'] } },
            { requestedAt: { gte: cutoff } },
          ] },
          select: { id: true },
        })).map((video) => video.id));
        // By the file a clip was cut from, so clips whose recording was removed from the list count too.
        const working = await prisma.clipJob.findMany({
          where: { creatorId: owner.id, automationSourceKey: { startsWith: folder }, OR: [
            { updatedAt: { gte: cutoff } },
            { executionStatus: { in: ['QUEUED', 'RUNNING'] } },
            { versions: { some: { renderStatus: { in: ['QUEUED', 'RUNNING'] } } } },
          ] },
          select: { automationSourceKey: true },
        });
        for (const clip of working) needed.add(idOf(clip.automationSourceKey!));
        for (const object of old.filter((o) => !needed.has(idOf(o.key)))) {
          await storage.delete(object.key);
          result.uploadObjects += 1;
          result.objectsDeleted += 1;
          result.bytesFreed += object.size;
        }
      } catch (error) {
        result.failed += 1;
        console.error('Media retention: uploaded originals could not be cleaned; will retry', owner.id, error instanceof Error ? error.message : error);
      }
    }
  }

  if (result.objectsDeleted || result.rejectedClips || result.freeClips || result.supersededVersions || result.failed) {
    log({
      event: 'MEDIA_RETENTION', ...result, days,
      // What was removed (first 50 of each), so support can answer "where did my video go?".
      rejectedClipIds: removedClipIds.REJECTED.slice(0, 50), freeClipIds: removedClipIds.FREE_UNAPPROVED.slice(0, 50),
      versions: removedVersions.slice(0, 50),
    });
  }
  return result;
}

/**
 * Claims today's pass across every upkeep worker (one row in UpkeepCursor). Returns false when another worker
 * (or this one) already ran it within `everyMs`.
 */
export async function claimRetentionRun(prisma: PrismaClient, now: Date, everyMs: number) {
  const claimed = await prisma.upkeepCursor.updateMany({
    where: { key: CURSOR_KEY, at: { lte: new Date(now.getTime() - everyMs) } },
    data: { at: now },
  });
  if (claimed.count) return true;
  if (await prisma.upkeepCursor.findUnique({ where: { key: CURSOR_KEY }, select: { key: true } })) return false;
  try {
    await prisma.upkeepCursor.create({ data: { key: CURSOR_KEY, at: now } });
    return true;
  } catch {
    return false; // another worker created it first
  }
}

/** Lets the next check run the pass again soon (a batch was full). */
async function releaseRetentionRun(prisma: PrismaClient) {
  await prisma.upkeepCursor.updateMany({ where: { key: CURSOR_KEY }, data: { at: new Date(0) } }).catch(() => undefined);
}

/**
 * Checks every hour whether a day has passed since the last retention pass, and runs it. Returns a stop
 * function. Upkeep workers only; without storage there is nothing to remove.
 */
export function startMediaRetention(params: {
  prisma: PrismaClient;
  storage: S3StorageConfig | null;
  log: (event: Record<string, unknown>) => void;
  onError?: (error: unknown) => void;
  checkEveryMs?: number;
}) {
  if (!params.storage || process.env['MEDIA_RETENTION_ENABLED'] === 'false') return () => undefined;
  const store = s3RetentionStorage(params.storage);
  let running: Promise<unknown> | undefined;
  const tick = () => {
    if (running) return;
    running = (async () => {
      // Files of clips people deleted, whatever the daily pass is up to.
      await removeDeletedMedia(params.prisma, store, 200);
      // With the disk nearly full the pass runs every hour and keeps downloaded recordings, only a cache, for a day.
      const tight = await diskNearlyFull();
      if (!await claimRetentionRun(params.prisma, new Date(), (tight ? DAY / 24 : DAY) - 5 * 60_000)) return;
      const days = retentionDaysFromEnv();
      if (tight) {
        if (days.sources > 0) days.sources = 1;
        params.log({ event: 'DISK_NEARLY_FULL', ...(await diskSpace()) });
      }
      const result = await runMediaRetentionPass(params.prisma, store, { days, log: params.log });
      if (result.more) await releaseRetentionRun(params.prisma);
    })()
      .catch((error) => {
        console.error('Media retention pass failed', error instanceof Error ? error.message : error);
        params.onError?.(error);
      })
      .finally(() => { running = undefined; });
  };
  const first = setTimeout(tick, 2 * 60_000);
  const timer = setInterval(tick, params.checkEveryMs ?? 60 * 60_000);
  first.unref();
  timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
