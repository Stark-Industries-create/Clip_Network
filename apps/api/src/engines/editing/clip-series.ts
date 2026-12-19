import type { PrismaClient } from '@prisma/client';
import { validatePostForPlatform } from '../../integrations/publishing.js';
import { planSeries, type PlannedSeries, type SeriesOptions } from '../discovery/series-planner.js';

/** Clips that can still join a series: not put away, not turned down. */
const OPEN_APPROVAL = ['DRAFT', 'AWAITING_APPROVAL', 'NEEDS_REVIEW', 'APPROVED'];
/** Posts no person has approved yet: their caption still follows the clip's title (as in clip-titles.ts). */
const EDITABLE_POST_STATUSES = ['BLOCKED', 'AWAITING_APPROVAL'];

function topicsOf(creativeSignalsJson: string | null | undefined): string[] {
  if (!creativeSignalsJson) return [];
  try {
    const topics = (JSON.parse(creativeSignalsJson) as { topics?: unknown }).topics;
    return Array.isArray(topics) ? topics.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

/** A caption with the clip's new part title and, for every part but the last, the line pointing to the next. */
export function seriesCaption(caption: string, oldTitle: string, newTitle: string, teaser: string | null) {
  let text = caption.includes(oldTitle) ? caption.replace(oldTitle, newTitle) : caption;
  if (teaser && !text.includes(teaser)) text = `${text.trimEnd()}\n\n${teaser}`;
  return text;
}

export interface SavedSeries {
  id: string;
  title: string;
  parts: { clipId: string; part: number; title: string }[];
}

/**
 * Plan series from one recording's clips and save them: each series becomes a ClipSeries, each clip in it
 * gets its part number, its "(Part N)" title and the line pointing to the next part, and captions nobody
 * approved yet follow. Clips already in a series are left alone, so running it again only groups new clips.
 * A clip a person renamed or grouped in the meantime keeps its place: that whole series is skipped.
 */
export async function planRecordingSeries(prisma: PrismaClient, workspaceId: string, channelVideoId: string,
  options: SeriesOptions = {}): Promise<SavedSeries[]> {
  const video = await prisma.channelVideo.findFirst({ where: { id: channelVideoId, workspaceId }, select: { id: true, creatorId: true } });
  if (!video) return [];
  const clips = await prisma.clipJob.findMany({
    where: { workspaceId, sourceVideoId: video.id, seriesId: null, archivedAt: null, approvalStatus: { in: OPEN_APPROVAL } },
    select: {
      id: true, title: true, startSec: true, endSec: true, transcript: true,
      highlight: { select: { category: true, creativeSignalsJson: true } },
    },
  });
  if (clips.length < 2) return [];
  const plans = planSeries(clips.map((clip) => ({
    id: clip.id, startSec: clip.startSec, endSec: clip.endSec, transcript: clip.transcript, title: clip.title,
    category: clip.highlight?.category ?? null, topics: topicsOf(clip.highlight?.creativeSignalsJson),
  })), options);
  const byId = new Map(clips.map((clip) => [clip.id, clip]));
  const saved: SavedSeries[] = [];
  for (const plan of plans) {
    const result = await saveSeries(prisma, workspaceId, video, plan, byId);
    if (result) saved.push(result);
  }
  return saved;
}

class SeriesConflict extends Error {}

async function saveSeries(prisma: PrismaClient, workspaceId: string, video: { id: string; creatorId: string }, plan: PlannedSeries,
  clips: ReadonlyMap<string, { id: string; title: string }>): Promise<SavedSeries | null> {
  try {
    return await prisma.$transaction(async (tx) => {
      const series = await tx.clipSeries.create({
        data: { workspaceId, creatorId: video.creatorId, channelVideoId: video.id, title: plan.title, partCount: plan.parts.length },
      });
      for (const part of plan.parts) {
        const clip = clips.get(part.momentId)!;
        // Compare-and-set on the title read above: a clip renamed or grouped since then is not taken over.
        const updated = await tx.clipJob.updateMany({
          where: { id: clip.id, workspaceId, seriesId: null, title: clip.title },
          data: { seriesId: series.id, seriesPart: part.part, seriesTeaser: part.teaser, title: part.title },
        });
        if (!updated.count) throw new SeriesConflict();
        const posts = await tx.publishPost.findMany({
          where: { clipJobId: clip.id, status: { in: EDITABLE_POST_STATUSES } },
          select: { id: true, platform: true, captionText: true, clipJob: { select: { durationSec: true } } },
        });
        for (const post of posts) {
          const captionText = seriesCaption(post.captionText, clip.title, part.title, part.teaser);
          if (captionText === post.captionText) continue;
          // A caption the platform would reject keeps its old text; the title still changes.
          if (!validatePostForPlatform({ platform: post.platform, durationSec: post.clipJob.durationSec, captionText }).valid) continue;
          await tx.publishPost.updateMany({
            where: { id: post.id, captionText: post.captionText, status: { in: EDITABLE_POST_STATUSES } }, data: { captionText },
          });
        }
      }
      await tx.auditLog.create({ data: {
        workspaceId, action: 'CLIP_SERIES_PLANNED', entityType: 'ClipSeries', entityId: series.id,
        details: JSON.stringify({ channelVideoId: video.id, parts: plan.parts.map((p) => ({ clipId: p.momentId, part: p.part, ending: p.ending })) }),
      } });
      return { id: series.id, title: series.title, parts: plan.parts.map((p) => ({ clipId: p.momentId, part: p.part, title: p.title })) };
    });
  } catch (error) {
    if (error instanceof SeriesConflict) return null;
    throw error;
  }
}

/**
 * Take a series apart: its clips become single clips again (titles stay as they are; a person can rename
 * them), and the series is removed. Returns false when there is no such series.
 */
export async function ungroupSeries(prisma: PrismaClient, workspaceId: string, seriesId: string) {
  return prisma.$transaction(async (tx) => {
    const series = await tx.clipSeries.findFirst({ where: { id: seriesId, workspaceId }, select: { id: true } });
    if (!series) return false;
    await tx.clipJob.updateMany({ where: { seriesId, workspaceId }, data: { seriesId: null, seriesPart: null, seriesTeaser: null } });
    await tx.clipSeries.delete({ where: { id: seriesId } });
    return true;
  });
}
