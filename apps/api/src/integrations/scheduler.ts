import type { PrismaClient } from '@prisma/client';
import { logSafeError } from '../engines/distribution/pipeline.js';
import { decodeXml } from './storage.js';
import { youTubeFetch } from '../engines/editing/yt-dlp-access.js';

export interface ParsedFeedVideo {
  externalVideoId: string;
  title: string;
  videoUrl: string;
  publishedAt: Date;
  streamStatus?: 'LIVE' | 'FINALIZING' | 'REPLAY';
  thumbnailUrl?: string | null;
  /** Length in seconds, when the platform listing reports it. */
  durationSec?: number;
  /** VIDEO (upload), STREAM (finished broadcast), SHORT or LIVE, when the listing tells them apart. */
  kind?: 'VIDEO' | 'STREAM' | 'SHORT' | 'LIVE';
  /** The channel tab it was listed on (YouTube), so each tab keeps its own discovery cursor. */
  discoveryTab?: 'videos' | 'streams' | 'shorts';
}

/** Parses usable entries from a public YouTube Atom feed in feed order. */
export function parseYouTubeAtomVideos(xml: string): ParsedFeedVideo[] {
  const videos = new Map<string, ParsedFeedVideo>();
  for (const [, entry = ''] of xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) {
    const videoId = entry.match(/<yt:videoId>([\w-]{11})<\/yt:videoId>/i)?.[1];
    const title = entry.match(/<title>([^<]+)<\/title>/i)?.[1]?.trim();
    const publication = entry.match(/<published>([^<]+)<\/published>/i)?.[1];
    const publishedAt = new Date(publication ?? '');
    if (!videoId || !title || Number.isNaN(publishedAt.getTime()) || videos.has(videoId)) continue;
    videos.set(videoId, {
      externalVideoId: videoId,
      title: decodeXml(title),
      videoUrl: `https://www.youtube.com/watch?v=${videoId}`,
      publishedAt,
      // The feed gives no length, but it links a Short to its own /shorts/ address.
      ...(entry.includes(`youtube.com/shorts/${videoId}`) ? { kind: 'SHORT' as const } : {}),
    });
  }
  return [...videos.values()];
}

export function parseYouTubeAtomLatestVideo(xml: string): ParsedFeedVideo | null {
  return parseYouTubeAtomVideos(xml)[0] ?? null;
}

const channelIdByHandle = new Map<string, string>();

/** Returns null when the channel URL is unsupported or the feed could not be read. */
export async function tryFetchYouTubeChannelVideos(channelUrl: string): Promise<ParsedFeedVideo[] | null> {
  try {
    const url = new URL(channelUrl);
    if (!['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname)) return null;
    let channelId = url.pathname.match(/^\/channel\/(UC[\w-]+)\/?$/)?.[1];
    const handle = channelId ? undefined : url.pathname.match(/^\/(@[^/]+)(?:\/(?:streams|videos|shorts))?\/?$/)?.[1];
    // A handle's channel ID never changes: the channel page is read once per process, not on every scan.
    if (handle) channelId = channelIdByHandle.get(handle.toLowerCase());
    if (!channelId) {
      if (!handle) return null;
      const page = await youTubeFetch(new URL(`/${handle}`, 'https://www.youtube.com'), {
        signal: AbortSignal.timeout(8_000), redirect: 'error',
      });
      if (!page.ok) return null;
      const html = await page.text();
      channelId = html.match(/<meta\s+itemprop="channelId"\s+content="(UC[\w-]{22})"/i)?.[1] ??
        html.match(/"externalId"\s*:\s*"(UC[\w-]{22})"/)?.[1];
      if (channelId && channelIdByHandle.size < 10_000) channelIdByHandle.set(handle.toLowerCase(), channelId);
    }
    if (!channelId) return null;
    const feedUrl = new URL('https://www.youtube.com/feeds/videos.xml');
    feedUrl.searchParams.set('channel_id', channelId);
    const res = await youTubeFetch(feedUrl, { signal: AbortSignal.timeout(5_000), redirect: 'error' });
    if (!res.ok) return null;
    const xml = await res.text();
    if (!/<feed\b[^>]*>/i.test(xml) || !/<\/feed>\s*$/i.test(xml)) return null;
    return parseYouTubeAtomVideos(xml);
  } catch {
    return null;
  }
}

/**
 * Starts a safe, non-overlapping background channel monitor interval.
 * Disabled automatically when NODE_ENV === 'test' or CHANNEL_MONITOR_INTERVAL_MS === '0'.
 * `onTickDone` (the worker heartbeat) runs after every tick, even when some workspaces failed: one
 * broken tenant must not make the whole worker look stopped. The heartbeat itself writes to the
 * database first, so a worker that cannot reach it still goes stale and is restarted.
 */
export function startBackgroundMonitorScheduler(
  prisma: PrismaClient,
  onTickWorkspace: (workspaceId: string) => Promise<void>,
  syncConnector?: () => Promise<void>,
  onTickDone?: (summary: { failedWorkspaces: number }) => Promise<void>,
): () => Promise<void> {
  if (process.env['NODE_ENV'] === 'test') return async () => {};
  const intervalMs = Number(process.env['CHANNEL_MONITOR_INTERVAL_MS'] ?? 300_000);
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) return async () => {};

  let activeTick: Promise<void> | undefined;
  let stopping = false;
  const tick = async () => {
    let failedWorkspaces = 0;
    try {
      if (syncConnector) {
        try {
          await syncConnector();
        } catch (error) {
          console.error('Source connector sync failed', logSafeError(error));
        }
      }
      const workspaces = await prisma.workspace.findMany({
        // Held recordings count too: a workspace that only pastes replays watches no channel, but its holds must resume.
        where: { deletionScheduledAt: null, OR: [{ creators: { some: { autoMonitorEnabled: true, watchNewRecordings: true } } }, { publishPosts: { some: { status: 'SUBMITTED' } } }, { channelVideos: { some: { planHold: { not: null } } } },
          // Automatic recordings still waiting on a channel nobody watches now: the tick sets them aside on a plan without watching.
          { channelVideos: { some: { detectionStatus: 'DETECTED', clipJobId: null, requestedAt: null } } }] },
        select: { id: true },
      });
      // Listing channels is network-bound, so a few workspaces are scanned at once.
      const width = Math.min(16, Math.max(1, Number(process.env['DISCOVERY_CONCURRENCY'] ?? 4) || 4));
      const queue = [...workspaces];
      await Promise.all(Array.from({ length: Math.min(width, queue.length) }, async () => {
        for (let ws = queue.shift(); ws && !stopping; ws = queue.shift()) {
          try {
            await onTickWorkspace(ws.id);
          } catch (error) {
            failedWorkspaces++;
            console.error('Workspace monitor failed', ws.id, logSafeError(error));
          }
        }
      }));
    } catch (error) {
      console.error('Channel monitor tick failed', logSafeError(error));
    }
    if (stopping) return;
    try {
      await onTickDone?.({ failedWorkspaces });
    } catch (error) {
      console.error('Worker heartbeat failed', logSafeError(error));
    }
  };
  const launch = () => {
    if (!stopping && !activeTick) {
      activeTick = tick().finally(() => { activeTick = undefined; });
    }
  };
  const timer = setInterval(launch, Math.max(30_000, intervalMs));
  if (syncConnector || onTickDone) launch();

  return async () => {
    stopping = true;
    clearInterval(timer);
    await activeTick;
  };
}
