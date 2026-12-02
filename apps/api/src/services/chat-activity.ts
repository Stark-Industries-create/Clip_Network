import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';

/**
 * Live chat as a highlight signal (docs/HIGHLIGHT_DISCOVERY_PLAN.md, D5). There is no supported way to read
 * chat of a past broadcast (Twitch has no VOD chat API; YouTube live chat closes when the stream ends), so a
 * chat connector (Twitch EventSub `channel.chat.message`, Kick `chat.message.sent` webhooks) counts messages
 * while the channel is live and posts the counts here. Only counts are stored: no text, no names.
 * Analysis turns bursts (against the channel's own normal rate) into moments to look at.
 */

export const CHAT_BUCKET_SEC = 10;
const PLATFORMS = ['TWITCH', 'KICK', 'YOUTUBE'] as const;

export interface ChatBucket {
  bucketStart: Date;
  messages: number;
}

/** Message times into 10-second buckets. */
export function bucketMessages(times: readonly Date[]): ChatBucket[] {
  const counts = new Map<number, number>();
  for (const t of times) {
    const start = Math.floor(t.getTime() / (CHAT_BUCKET_SEC * 1000)) * CHAT_BUCKET_SEC * 1000;
    counts.set(start, (counts.get(start) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => a[0] - b[0]).map(([start, messages]) => ({ bucketStart: new Date(start), messages }));
}

/** Add counts (several connectors, or retries of a partial batch, add up rather than overwrite). */
export async function recordChatActivity(prisma: PrismaClient, platform: string, channel: string, buckets: readonly ChatBucket[]) {
  const key = { platform, channel: channel.toLowerCase() };
  for (const b of buckets) {
    await prisma.chatActivity.upsert({
      where: { platform_channel_bucketStart: { ...key, bucketStart: b.bucketStart } },
      create: { ...key, bucketStart: b.bucketStart, messages: b.messages },
      update: { messages: { increment: b.messages } },
    });
  }
  return buckets.length;
}

const median = (xs: readonly number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * Seconds (from `startMs`) of chat bursts: buckets at least `minZ` robust z-scores above the channel's
 * normal rate (median and MAD of `baseline`), local maxima, at least `gapSec` apart.
 */
export function chatBursts(buckets: readonly ChatBucket[], baseline: readonly number[], startMs: number, minZ = 3, gapSec = 30): number[] {
  const center = median(baseline);
  const mad = median(baseline.map((x) => Math.abs(x - center))) * 1.4826;
  const scale = Math.max(1, mad);
  const z = buckets.map((b) => (b.messages - center) / scale);
  const peaks: number[] = [];
  z.forEach((value, i) => {
    if (value < minZ) return;
    if ((i > 0 && z[i - 1]! > value) || (i < z.length - 1 && z[i + 1]! >= value)) return;
    const t = (buckets[i]!.bucketStart.getTime() - startMs) / 1000 + CHAT_BUCKET_SEC / 2;
    if (peaks.length && t - peaks.at(-1)! < gapSec) return;
    peaks.push(Math.round(t * 10) / 10);
  });
  return peaks;
}

/**
 * Chat bursts during a recording, as recording seconds. `startedAt` is when the broadcast began (the
 * recording's publish time on Twitch and Kick). Empty when no counts were captured for the broadcast.
 */
export async function chatPeaksForRecording(prisma: PrismaClient, params: { platform: string; channel: string; startedAt: Date; durationSec: number }) {
  const channel = params.channel.toLowerCase();
  const start = params.startedAt;
  const end = new Date(start.getTime() + params.durationSec * 1000);
  const during = await prisma.chatActivity.findMany({
    where: { platform: params.platform, channel, bucketStart: { gte: start, lt: end } }, orderBy: { bucketStart: 'asc' },
    select: { bucketStart: true, messages: true },
  });
  if (during.length < 30) return [];
  const before = await prisma.chatActivity.findMany({
    where: { platform: params.platform, channel, bucketStart: { gte: new Date(start.getTime() - 30 * 86_400_000), lt: end } },
    select: { messages: true }, take: 20_000,
  });
  return chatBursts(during, before.map((b) => b.messages), start.getTime());
}

function secretMatches(given: string | undefined, expected: string) {
  if (!given) return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * POST /api/v1/integrations/chat-activity, for the chat connector only (header `x-chat-ingest-secret`
 * must equal CHAT_INGEST_SECRET; without that setting the route is closed).
 * Body: { platform, channel, buckets: [{ at: ISO time of the bucket start, messages }] } (at most 1000 buckets).
 */
export function registerChatActivityRoutes(app: FastifyInstance, prisma: PrismaClient) {
  app.post('/api/v1/integrations/chat-activity', async (request, reply) => {
    const secret = process.env['CHAT_INGEST_SECRET']?.trim();
    if (!secret || !secretMatches(request.headers['x-chat-ingest-secret'] as string | undefined, secret)) {
      return reply.status(401).send({ success: false, error: 'Not allowed.' });
    }
    const body = request.body as { platform?: unknown; channel?: unknown; buckets?: unknown };
    const platform = String(body?.platform ?? '').toUpperCase();
    const channel = typeof body?.channel === 'string' ? body.channel.trim() : '';
    if (!(PLATFORMS as readonly string[]).includes(platform) || !/^[\w.-]{1,64}$/.test(channel) || !Array.isArray(body?.buckets) || body.buckets.length > 1000) {
      return reply.status(400).send({ success: false, error: 'Send platform, channel and up to 1000 buckets.' });
    }
    const buckets: ChatBucket[] = [];
    for (const raw of body.buckets as unknown[]) {
      const b = raw as { at?: unknown; messages?: unknown };
      const at = new Date(String(b?.at ?? ''));
      const messages = Number(b?.messages);
      if (Number.isNaN(at.getTime()) || !Number.isInteger(messages) || messages < 0 || messages > 100_000) {
        return reply.status(400).send({ success: false, error: 'Each bucket needs an ISO time and a whole number of messages.' });
      }
      const bucketStart = new Date(Math.floor(at.getTime() / (CHAT_BUCKET_SEC * 1000)) * CHAT_BUCKET_SEC * 1000);
      buckets.push({ bucketStart, messages });
    }
    return { success: true, data: { stored: await recordChatActivity(prisma, platform, channel, buckets) } };
  });
}
