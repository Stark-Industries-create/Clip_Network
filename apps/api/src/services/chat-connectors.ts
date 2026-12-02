import { createHmac, timingSafeEqual, verify } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { CHAT_BUCKET_SEC, recordChatActivity, type ChatBucket } from './chat-activity.js';

/**
 * Live chat connectors (docs/HIGHLIGHT_DISCOVERY_PLAN.md, D5): Twitch EventSub `channel.chat.message` and Kick
 * `chat.message.sent` webhooks. Each message only bumps a counter for its channel's 10-second bucket in
 * memory; the counts are written every few seconds. Message text and chatter names are never stored.
 *
 * Twitch (dev.twitch.tv/docs/eventsub/handling-webhook-events): HMAC-SHA256 of id + timestamp + raw body
 * with TWITCH_EVENTSUB_SECRET, header `Twitch-Eventsub-Message-Signature: sha256=<hex>`; the callback
 * verification challenge is answered as text/plain.
 * Kick (docs.kick.com/events/webhook-security): RSA-SHA256 (PKCS#1 v1.5) over `id.timestamp.body` with Kick's
 * public key (GET https://api.kick.com/public/v1/public-key, or KICK_WEBHOOK_PUBLIC_KEY), base64 signature.
 */

/** Notifications older than this are refused (replays). */
const MAX_AGE_MS = 10 * 60_000;
/** Message ids remembered to drop duplicate deliveries (both platforms deliver at least once). */
const SEEN_IDS = 20_000;

export class ChatAggregator {
  private counts = new Map<string, number>();
  private seen = new Set<string>();

  /** Count one message; false for a delivery already counted. */
  add(platform: string, channel: string, at: Date, messageId?: string): boolean {
    if (messageId) {
      const key = `${platform}:${messageId}`;
      if (this.seen.has(key)) return false;
      this.seen.add(key);
      if (this.seen.size > SEEN_IDS) this.seen.delete(this.seen.values().next().value!);
    }
    const bucket = Math.floor(at.getTime() / (CHAT_BUCKET_SEC * 1000)) * CHAT_BUCKET_SEC * 1000;
    const key = `${platform}\u0000${channel.toLowerCase()}\u0000${bucket}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    return true;
  }

  /** Take every pending count, grouped by channel. */
  drain(): { platform: string; channel: string; buckets: ChatBucket[] }[] {
    const groups = new Map<string, { platform: string; channel: string; buckets: ChatBucket[] }>();
    for (const [key, messages] of this.counts) {
      const [platform, channel, bucket] = key.split('\u0000') as [string, string, string];
      const g = groups.get(`${platform}\u0000${channel}`) ?? groups.set(`${platform}\u0000${channel}`, { platform, channel, buckets: [] }).get(`${platform}\u0000${channel}`)!;
      g.buckets.push({ bucketStart: new Date(Number(bucket)), messages });
    }
    this.counts.clear();
    return [...groups.values()];
  }
}

/** Write pending counts now; counts that fail to write are put back for the next flush. */
export async function flushChat(prisma: PrismaClient, aggregator: ChatAggregator) {
  for (const group of aggregator.drain()) {
    try {
      await recordChatActivity(prisma, group.platform, group.channel, group.buckets);
    } catch (error) {
      for (const b of group.buckets) for (let i = 0; i < b.messages; i++) aggregator.add(group.platform, group.channel, b.bucketStart);
      throw error;
    }
  }
}

export function verifyTwitchSignature(secret: string, id: string, timestamp: string, body: Buffer | string, header: string | undefined) {
  if (!header?.startsWith('sha256=')) return false;
  const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(id + timestamp).update(body).digest('hex')}`);
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function verifyKickSignature(publicKeyPem: string, id: string, timestamp: string, body: Buffer | string, signatureBase64: string | undefined) {
  if (!signatureBase64) return false;
  try {
    const data = Buffer.concat([Buffer.from(`${id}.${timestamp}.`), Buffer.isBuffer(body) ? body : Buffer.from(body)]);
    return verify('sha256', data, publicKeyPem, Buffer.from(signatureBase64, 'base64'));
  } catch {
    return false;
  }
}

/** Kick's webhook public key: KICK_WEBHOOK_PUBLIC_KEY, else fetched (and cached for an hour); it can rotate. */
export function kickPublicKeySource(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch) {
  let cached: { pem: string; at: number } | null = null;
  return async (refresh = false): Promise<string> => {
    const configured = env['KICK_WEBHOOK_PUBLIC_KEY']?.trim();
    if (configured) return configured.replace(/\\n/g, '\n').trim();
    if (cached && !refresh && Date.now() - cached.at < 3_600_000) return cached.pem;
    const response = await fetchImpl('https://api.kick.com/public/v1/public-key', { redirect: 'error', signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Kick public key unavailable (${response.status})`);
    const text = await response.text();
    let pem = text;
    try {
      const json = JSON.parse(text) as { data?: { public_key?: string } };
      if (json?.data?.public_key) pem = json.data.public_key;
    } catch { /* plain PEM */ }
    if (!pem.includes('PUBLIC KEY')) throw new Error('Kick public key response was not a PEM key');
    cached = { pem, at: Date.now() };
    return pem;
  };
}

const header = (headers: Record<string, unknown>, name: string) => {
  const v = headers[name.toLowerCase()];
  return typeof v === 'string' ? v : undefined;
};
const fresh = (timestamp: string | undefined) => {
  const t = Date.parse(timestamp ?? '');
  return Number.isFinite(t) && Math.abs(Date.now() - t) <= MAX_AGE_MS;
};
/** The exact bytes received (server.ts keeps them for webhook signatures). */
const rawBodyOf = (request: { body: unknown }) => (request as { rawBody?: Buffer }).rawBody ?? Buffer.from(JSON.stringify(request.body ?? {}));

/**
 * POST /api/v1/integrations/twitch/eventsub (needs TWITCH_EVENTSUB_SECRET) and
 * POST /api/v1/integrations/kick/webhook (Kick's signature). Both answer fast; counts are written by the flush loop.
 */
export function registerChatConnectorRoutes(app: FastifyInstance, aggregator: ChatAggregator, kickKey: (refresh?: boolean) => Promise<string>) {
  app.post('/api/v1/integrations/twitch/eventsub', async (request, reply) => {
    const secret = process.env['TWITCH_EVENTSUB_SECRET']?.trim();
    const id = header(request.headers, 'Twitch-Eventsub-Message-Id');
    const timestamp = header(request.headers, 'Twitch-Eventsub-Message-Timestamp');
    if (!secret || !id || !timestamp || !verifyTwitchSignature(secret, id, timestamp, rawBodyOf(request), header(request.headers, 'Twitch-Eventsub-Message-Signature'))) {
      return reply.status(403).send();
    }
    if (!fresh(timestamp)) return reply.status(403).send();
    const type = header(request.headers, 'Twitch-Eventsub-Message-Type');
    const body = request.body as { challenge?: unknown; subscription?: { type?: string; status?: string }; event?: Record<string, unknown> };
    if (type === 'webhook_callback_verification' && typeof body?.challenge === 'string') {
      return reply.status(200).header('Content-Type', 'text/plain').send(body.challenge);
    }
    if (type === 'notification' && body?.subscription?.type === 'channel.chat.message') {
      const channel = body.event?.['broadcaster_user_login'];
      const messageId = body.event?.['message_id'];
      if (typeof channel === 'string' && channel) aggregator.add('TWITCH', channel, new Date(timestamp), typeof messageId === 'string' ? messageId : id);
    } else if (type === 'revocation') {
      console.warn(JSON.stringify({ level: 'warn', event: 'TWITCH_CHAT_SUBSCRIPTION_REVOKED', status: body?.subscription?.status ?? 'unknown' }));
    }
    return reply.status(204).send();
  });

  app.post('/api/v1/integrations/kick/webhook', async (request, reply) => {
    const id = header(request.headers, 'Kick-Event-Message-Id');
    const timestamp = header(request.headers, 'Kick-Event-Message-Timestamp');
    const signature = header(request.headers, 'Kick-Event-Signature');
    if (!id || !timestamp || !signature) return reply.status(403).send();
    const raw = rawBodyOf(request);
    let valid = false;
    try {
      valid = verifyKickSignature(await kickKey(), id, timestamp, raw, signature)
        // The key may have rotated: fetch it once more before refusing.
        || verifyKickSignature(await kickKey(true), id, timestamp, raw, signature);
    } catch (error) {
      console.warn('Kick webhook key unavailable', error instanceof Error ? error.message : 'unknown');
      return reply.status(503).send();
    }
    if (!valid || !fresh(timestamp)) return reply.status(403).send();
    if (header(request.headers, 'Kick-Event-Type') === 'chat.message.sent') {
      const event = request.body as { message_id?: unknown; created_at?: unknown; broadcaster?: { channel_slug?: unknown } };
      const channel = event?.broadcaster?.channel_slug;
      const at = new Date(typeof event?.created_at === 'string' ? event.created_at : timestamp);
      if (typeof channel === 'string' && channel && !Number.isNaN(at.getTime())) {
        aggregator.add('KICK', channel, at, typeof event.message_id === 'string' ? event.message_id : id);
      }
    }
    return reply.status(200).send();
  });
}

/** Write counts every `intervalMs`; the returned function stops the loop after a last flush. */
export function startChatFlush(prisma: PrismaClient, aggregator: ChatAggregator, intervalMs = 5_000) {
  let running: Promise<unknown> | undefined;
  const flush = () => {
    running ??= flushChat(prisma, aggregator)
      .catch((error) => console.error('Chat counts could not be saved', error instanceof Error ? error.message : 'unknown'))
      .finally(() => { running = undefined; });
    return running;
  };
  const timer = setInterval(() => void flush(), intervalMs);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await running;
    await flush();
  };
}

/**
 * Subscribe to a Twitch channel's chat over webhooks. Needs an app access token; the bot account must have
 * granted `user:read:chat` + `user:bot`, and the broadcaster `channel:bot` (unless the bot is a moderator).
 */
export async function subscribeTwitchChat(params: {
  clientId: string; appAccessToken: string; broadcasterUserId: string; botUserId: string; callbackUrl: string; secret: string; fetchImpl?: typeof fetch;
}) {
  if (params.secret.length < 10 || params.secret.length > 100) throw new Error('TWITCH_EVENTSUB_SECRET must be 10 to 100 characters');
  if (!params.callbackUrl.startsWith('https://')) throw new Error('The callback must be an HTTPS URL on port 443');
  const response = await (params.fetchImpl ?? fetch)('https://api.twitch.tv/helix/eventsub/subscriptions', {
    method: 'POST', redirect: 'error',
    headers: { Authorization: `Bearer ${params.appAccessToken}`, 'Client-Id': params.clientId, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'channel.chat.message', version: '1',
      condition: { broadcaster_user_id: params.broadcasterUserId, user_id: params.botUserId },
      transport: { method: 'webhook', callback: params.callbackUrl, secret: params.secret },
    }),
  });
  if (response.status !== 202) throw new Error(`Twitch refused the chat subscription (${response.status})`);
  return response.json() as Promise<unknown>;
}

/** Subscribe to a Kick channel's chat webhooks (user token with events:subscribe, or an app token with the broadcaster's id). */
export async function subscribeKickChat(params: { accessToken: string; broadcasterUserId?: number; fetchImpl?: typeof fetch }) {
  const response = await (params.fetchImpl ?? fetch)('https://api.kick.com/public/v1/events/subscriptions', {
    method: 'POST', redirect: 'error',
    headers: { Authorization: `Bearer ${params.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      method: 'webhook', events: [{ name: 'chat.message.sent', version: 1 }],
      ...(params.broadcasterUserId !== undefined ? { broadcaster_user_id: params.broadcasterUserId } : {}),
    }),
  });
  if (!response.ok) throw new Error(`Kick refused the chat subscription (${response.status})`);
  return response.json() as Promise<unknown>;
}
