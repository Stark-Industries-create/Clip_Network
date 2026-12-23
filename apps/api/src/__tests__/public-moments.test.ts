import Fastify from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { PUBLIC_MOMENTS_PER_DAY, PUBLIC_MOMENTS_PER_HOUR, PUBLIC_MOMENTS_SHOWN, publicMoments, registerPublicMomentRoutes } from '../public-moments-routes.js';

/** json3 captions: varied spoken sentences five seconds apart, each word 0.3 s. */
const SENTENCES = ['Wait what just happened there?', 'No way he actually hit that shot!', 'That was the craziest play of the whole night.',
  'Chat, did you see that?', 'Okay okay we are back.'];
function captions(sentences: number) {
  const events = Array.from({ length: sentences }, (_, i) => ({
    tStartMs: i * 5000,
    segs: SENTENCES[i % SENTENCES.length]!.split(' ').map((w, j) => ({ utf8: `${w} `, tOffsetMs: j * 300 })),
  }));
  return { events };
}

// No database in this test: the shared limiter falls back to counting in this process.
const noDb = { rateLimitBucket: { upsert: () => Promise.reject(new Error('no db')) } } as unknown as PrismaClient;

function server(fetchCaptions: (url: string) => Promise<unknown | null>) {
  const app = Fastify();
  registerPublicMomentRoutes(app, noDb, { fetchCaptions });
  return app;
}
const ask = (app: ReturnType<typeof Fastify>, url: unknown, ip = '203.0.113.5') =>
  app.inject({ method: 'POST', url: '/api/v1/public/moments', payload: { url }, remoteAddress: ip });

describe('public moment finder', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);

  it('picks at most the shown number of moments from captions', () => {
    const moments = publicMoments(captions(120));
    expect(moments.length).toBeGreaterThan(0);
    expect(moments.length).toBeLessThanOrEqual(PUBLIC_MOMENTS_SHOWN);
    for (const m of moments) expect(m.endSec).toBeGreaterThan(m.startSec);
  });

  it('refuses links it cannot read', async () => {
    const res = await ask(server(async () => null), 'https://example.com/video');
    expect(res.statusCode).toBe(400);
  });

  it('answers Twitch and Kick as not supported without downloading anything', async () => {
    const fetchCaptions = vi.fn(async () => null);
    const res = await ask(server(fetchCaptions), 'https://www.twitch.tv/videos/123456789');
    expect(res.json().data).toEqual({ supported: false, platform: 'TWITCH' });
    expect(fetchCaptions).not.toHaveBeenCalled();
  });

  it('finds YouTube moments, says when there are no captions, and caches per video', async () => {
    const fetchCaptions = vi.fn(async (url: string) => (url.includes('AAAAAAAAAAA') ? captions(120) : null));
    const app = server(fetchCaptions);
    const first = await ask(app, 'https://www.youtube.com/watch?v=AAAAAAAAAAA');
    expect(first.json().data.supported).toBe(true);
    expect(first.json().data.moments.length).toBeGreaterThan(0);
    await ask(app, 'https://youtu.be/AAAAAAAAAAA');
    expect(fetchCaptions).toHaveBeenCalledTimes(1);
    const none = await ask(app, 'https://www.youtube.com/watch?v=BBBBBBBBBBB');
    expect(none.json().data).toMatchObject({ moments: [], reason: 'NO_CAPTIONS' });
  });

  it('limits each address per day', async () => {
    const app = server(async () => null);
    for (let i = 0; i < PUBLIC_MOMENTS_PER_DAY; i += 1) {
      expect((await ask(app, `https://www.youtube.com/watch?v=CCCCCCCCCC${i}`, '198.51.100.9')).statusCode).toBe(200);
    }
    const over = await ask(app, 'https://www.youtube.com/watch?v=DDDDDDDDDDD', '198.51.100.9');
    expect(over.statusCode).toBe(429);
  });

  it('stops downloading for everyone once the hourly total is reached, whoever asks', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-01T10:00:00Z') });
    try {
      const fetchCaptions = vi.fn(async () => null);
      const app = server(fetchCaptions);
      const id = (i: number) => `EEEEEEEE${String(i).padStart(3, '0')}`;
      for (let i = 0; i < PUBLIC_MOMENTS_PER_HOUR; i += 1) {
        expect((await ask(app, `https://www.youtube.com/watch?v=${id(i)}`, `192.0.2.${i}`)).statusCode).toBe(200);
      }
      const over = await ask(app, `https://www.youtube.com/watch?v=${id(900)}`, '192.0.2.200');
      expect(over.statusCode).toBe(503);
      expect(over.json().errorCode).toBe('BUSY');
      expect(fetchCaptions).toHaveBeenCalledTimes(PUBLIC_MOMENTS_PER_HOUR);
    } finally {
      vi.useRealTimers();
    }
  });
});
