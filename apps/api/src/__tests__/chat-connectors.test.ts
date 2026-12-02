import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import {
  ChatAggregator, flushChat, kickPublicKeySource, registerChatConnectorRoutes, subscribeKickChat, subscribeTwitchChat, verifyKickSignature, verifyTwitchSignature,
} from '../services/chat-connectors.js';
import { deadEdges } from '../engines/editing/clip-qa.js';
import { shiftClipTimings } from '../engines/editing/render-clip.js';

const SECRET = 'twitch-secret-1234';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();

/** An app with the same raw-body JSON parser as server.ts. */
function appWith(aggregator: ChatAggregator, kickKey = async () => PEM) {
  const app = Fastify();
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body: Buffer, done) => {
    (req as { rawBody?: Buffer }).rawBody = body;
    try { done(null, body.length ? JSON.parse(body.toString('utf8')) : {}); } catch (error) { done(error as Error, undefined); }
  });
  registerChatConnectorRoutes(app, aggregator, kickKey);
  return app;
}

const twitchHeaders = (body: string, type: string, timestamp = new Date().toISOString(), id = 'm-1', secret = SECRET) => ({
  'content-type': 'application/json', 'twitch-eventsub-message-id': id, 'twitch-eventsub-message-timestamp': timestamp, 'twitch-eventsub-message-type': type,
  'twitch-eventsub-message-signature': `sha256=${createHmac('sha256', secret).update(id + timestamp + body).digest('hex')}`,
});

describe('Chat counting', () => {
  it('counts per channel and 10-second bucket, once per message id', () => {
    const agg = new ChatAggregator();
    const at = new Date('2026-12-01T20:00:03Z');
    expect(agg.add('TWITCH', 'Streamer', at, 'a')).toBe(true);
    expect(agg.add('TWITCH', 'streamer', new Date('2026-12-01T20:00:09Z'), 'b')).toBe(true);
    expect(agg.add('TWITCH', 'streamer', at, 'a')).toBe(false);
    agg.add('KICK', 'other', new Date('2026-12-01T20:00:15Z'));
    expect(agg.drain()).toEqual([
      { platform: 'TWITCH', channel: 'streamer', buckets: [{ bucketStart: new Date('2026-12-01T20:00:00Z'), messages: 2 }] },
      { platform: 'KICK', channel: 'other', buckets: [{ bucketStart: new Date('2026-12-01T20:00:10Z'), messages: 1 }] },
    ]);
    expect(agg.drain()).toEqual([]);
  });

  it('keeps counts that could not be written for the next flush', async () => {
    const agg = new ChatAggregator();
    agg.add('TWITCH', 's', new Date('2026-12-01T20:00:00Z'));
    const failing = { chatActivity: { upsert: async () => { throw new Error('db down'); } } } as unknown as PrismaClient;
    await expect(flushChat(failing, agg)).rejects.toThrow('db down');
    const writes: unknown[] = [];
    await flushChat({ chatActivity: { upsert: async (a: unknown) => { writes.push(a); return {}; } } } as unknown as PrismaClient, agg);
    expect(writes).toHaveLength(1);
  });
});

describe('Webhook signatures', () => {
  it('checks the Twitch HMAC over id, timestamp and the raw body', () => {
    const body = '{"a":1}';
    const h = twitchHeaders(body, 'notification', '2026-12-01T20:00:00Z');
    expect(verifyTwitchSignature(SECRET, 'm-1', '2026-12-01T20:00:00Z', body, h['twitch-eventsub-message-signature'])).toBe(true);
    expect(verifyTwitchSignature(SECRET, 'm-1', '2026-12-01T20:00:00Z', '{"a":2}', h['twitch-eventsub-message-signature'])).toBe(false);
    expect(verifyTwitchSignature(SECRET, 'm-1', '2026-12-01T20:00:00Z', body, undefined)).toBe(false);
  });

  it("checks Kick's RSA signature over id.timestamp.body", () => {
    const body = '{"x":1}';
    const sig = sign('sha256', Buffer.from(`id1.2026-12-01T20:00:00Z.${body}`), privateKey).toString('base64');
    expect(verifyKickSignature(PEM, 'id1', '2026-12-01T20:00:00Z', body, sig)).toBe(true);
    expect(verifyKickSignature(PEM, 'id2', '2026-12-01T20:00:00Z', body, sig)).toBe(false);
    expect(verifyKickSignature('not a key', 'id1', '2026-12-01T20:00:00Z', body, sig)).toBe(false);
  });
});

describe('Chat webhook routes', () => {
  afterEach(() => { delete process.env['TWITCH_EVENTSUB_SECRET']; });

  it('answers the Twitch challenge, counts chat messages and refuses bad or stale deliveries', async () => {
    process.env['TWITCH_EVENTSUB_SECRET'] = SECRET;
    const agg = new ChatAggregator();
    const app = appWith(agg);
    const challenge = JSON.stringify({ challenge: 'pogchamp-123', subscription: { type: 'channel.chat.message' } });
    const verified = await app.inject({ method: 'POST', url: '/api/v1/integrations/twitch/eventsub', headers: twitchHeaders(challenge, 'webhook_callback_verification'), payload: challenge });
    expect(verified.statusCode).toBe(200);
    expect(verified.headers['content-type']).toMatch(/text\/plain/);
    expect(verified.body).toBe('pogchamp-123');
    const note = JSON.stringify({ subscription: { type: 'channel.chat.message' }, event: { broadcaster_user_login: 'Streamer', message_id: 'x1', message: { text: 'hi' } } });
    expect((await app.inject({ method: 'POST', url: '/api/v1/integrations/twitch/eventsub', headers: twitchHeaders(note, 'notification', undefined, 'n1'), payload: note })).statusCode).toBe(204);
    const forged = { ...twitchHeaders(note, 'notification', undefined, 'n2'), 'twitch-eventsub-message-signature': 'sha256=00' };
    expect((await app.inject({ method: 'POST', url: '/api/v1/integrations/twitch/eventsub', headers: forged, payload: note })).statusCode).toBe(403);
    const old = new Date(Date.now() - 20 * 60_000).toISOString();
    expect((await app.inject({ method: 'POST', url: '/api/v1/integrations/twitch/eventsub', headers: twitchHeaders(note, 'notification', old, 'n3'), payload: note })).statusCode).toBe(403);
    const drained = agg.drain();
    expect(drained).toEqual([{ platform: 'TWITCH', channel: 'streamer', buckets: [expect.objectContaining({ messages: 1 })] }]);
    await app.close();
  });

  it('refuses Twitch deliveries when no secret is configured', async () => {
    const app = appWith(new ChatAggregator());
    const body = '{}';
    expect((await app.inject({ method: 'POST', url: '/api/v1/integrations/twitch/eventsub', headers: twitchHeaders(body, 'notification'), payload: body })).statusCode).toBe(403);
    await app.close();
  });

  it('counts signed Kick chat events and refuses unsigned ones', async () => {
    const agg = new ChatAggregator();
    const app = appWith(agg);
    const body = JSON.stringify({ message_id: 'k1', created_at: new Date().toISOString(), broadcaster: { channel_slug: 'kickstreamer' }, content: 'hello' });
    const timestamp = new Date().toISOString();
    const headers = {
      'content-type': 'application/json', 'kick-event-message-id': 'evt1', 'kick-event-message-timestamp': timestamp, 'kick-event-type': 'chat.message.sent',
      'kick-event-signature': sign('sha256', Buffer.from(`evt1.${timestamp}.${body}`), privateKey).toString('base64'),
    };
    expect((await app.inject({ method: 'POST', url: '/api/v1/integrations/kick/webhook', headers, payload: body })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/v1/integrations/kick/webhook', headers: { ...headers, 'kick-event-signature': 'AAAA' }, payload: body })).statusCode).toBe(403);
    expect(agg.drain()).toEqual([{ platform: 'KICK', channel: 'kickstreamer', buckets: [expect.objectContaining({ messages: 1 })] }]);
    const noKey = appWith(new ChatAggregator(), async () => { throw new Error('offline'); });
    expect((await noKey.inject({ method: 'POST', url: '/api/v1/integrations/kick/webhook', headers, payload: body })).statusCode).toBe(503);
    await app.close();
    await noKey.close();
  });

  it("reads Kick's public key from settings or Kick, and caches it", async () => {
    // From settings (escaped newlines allowed, as in a one-line environment variable).
    expect(await kickPublicKeySource({ KICK_WEBHOOK_PUBLIC_KEY: PEM.replace(/\n/g, '\\n') })()).toBe(PEM.trim());
    let calls = 0;
    const fetchImpl = (async () => { calls++; return new Response(JSON.stringify({ data: { public_key: PEM } })); }) as typeof fetch;
    const source = kickPublicKeySource({}, fetchImpl);
    expect(await source()).toBe(PEM);
    await source();
    expect(calls).toBe(1);
    await source(true);
    expect(calls).toBe(2);
  });
});

describe('Chat subscriptions', () => {
  it('subscribes Twitch chat over webhooks with the documented body', async () => {
    let sent: { url: string; init: RequestInit } | undefined;
    const fetchImpl = (async (url: string, init: RequestInit) => { sent = { url, init }; return new Response('{"data":[]}', { status: 202 }); }) as unknown as typeof fetch;
    await subscribeTwitchChat({ clientId: 'c', appAccessToken: 't', broadcasterUserId: '1', botUserId: '2', callbackUrl: 'https://api.example/cb', secret: SECRET, fetchImpl });
    expect(sent!.url).toBe('https://api.twitch.tv/helix/eventsub/subscriptions');
    expect(JSON.parse(String(sent!.init.body))).toEqual({
      type: 'channel.chat.message', version: '1', condition: { broadcaster_user_id: '1', user_id: '2' },
      transport: { method: 'webhook', callback: 'https://api.example/cb', secret: SECRET },
    });
    await expect(subscribeTwitchChat({ clientId: 'c', appAccessToken: 't', broadcasterUserId: '1', botUserId: '2', callbackUrl: 'https://x', secret: 'short', fetchImpl }))
      .rejects.toThrow('10 to 100');
  });

  it('subscribes Kick chat events', async () => {
    let body: unknown;
    const fetchImpl = (async (_url: string, init: RequestInit) => { body = JSON.parse(String(init.body)); return new Response('{"data":[]}'); }) as unknown as typeof fetch;
    await subscribeKickChat({ accessToken: 't', broadcasterUserId: 42, fetchImpl });
    expect(body).toEqual({ method: 'webhook', events: [{ name: 'chat.message.sent', version: 1 }], broadcaster_user_id: 42 });
  });
});

describe('Quality check auto-trim', () => {
  const span = (startSec: number, endSec: number) => ({ startSec, endSec, durationSec: endSec - startSec });
  const m = (over: Partial<Parameters<typeof deadEdges>[0]>) => ({ durationSec: 30, black: [], silence: [], loudness: { integratedLufs: -16, loudnessRangeLu: 5, truePeakDbtp: -1 }, captionWer: null, ...over });

  it('cuts black or silent openings and silent endings, and nothing else', () => {
    expect(deadEdges(m({ black: [span(0, 1.2)] }))).toEqual({ leadSec: 1.05, tailSec: 0 });
    expect(deadEdges(m({ silence: [span(0, 2), span(27, 30)] }))).toEqual({ leadSec: 1.85, tailSec: 2.7 });
    expect(deadEdges(m({ silence: [span(10, 14)] }))).toBeNull();
    // Too little left after trimming.
    expect(deadEdges(m({ durationSec: 8, silence: [span(0, 4)] }))).toBeNull();
  });

  it('moves sound effects and speaker turns with the new start', () => {
    expect(JSON.parse(shiftClipTimings(JSON.stringify([{ preset: 'POP', atSec: 3 }, { preset: 'POP', atSec: 0.5 }]), 1, 20))).toEqual([{ preset: 'POP', atSec: 2 }]);
    expect(JSON.parse(shiftClipTimings(JSON.stringify([{ speaker: 'A', start: 0, end: 5 }]), 1, 20))).toEqual([{ speaker: 'A', start: 0, end: 4 }]);
  });
});
