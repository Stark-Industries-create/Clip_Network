import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { encoderThreads } from '@clip-network/clip-engine';
import { listenForWork, type PgClientFactory } from '../services/work-notify.js';
import { startWorkerPool } from '../services/worker-pool.js';
import { discoverHighlights } from '../engines/discovery/cascade.js';
import type { S3StorageConfig } from '../integrations/storage.js';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A fake pg client: records queries, lets the test emit notifications and errors. */
function fakeClients() {
  const clients: (EventEmitter & { queries: string[]; ended: boolean })[] = [];
  const factory: PgClientFactory = () => {
    const c = Object.assign(new EventEmitter(), {
      queries: [] as string[], ended: false,
      connect: async () => undefined,
      query: async (sql: string) => { c.queries.push(sql); return {}; },
      end: async () => { c.ended = true; },
    });
    clients.push(c);
    return c as never;
  };
  return { clients, factory };
}

describe('Instant wake-up over LISTEN/NOTIFY', () => {
  const env = { DATABASE_URL: 'postgresql://u:p@db:5432/app' };

  it('listens on the work channel and wakes once per burst of notifications', async () => {
    const { clients, factory } = fakeClients();
    const woke: string[] = [];
    const stop = listenForWork((t) => woke.push(t), { env, clientFactory: factory, debounceMs: 20 })!;
    await wait(5);
    expect(clients[0]!.queries).toEqual(['LISTEN clip_work']);
    await wait(30);
    woke.length = 0; // the look after connecting
    for (let i = 0; i < 5; i++) clients[0]!.emit('notification', { channel: 'clip_work', payload: 'ClipJob' });
    clients[0]!.emit('notification', { channel: 'other', payload: 'x' });
    await wait(40);
    expect(woke).toEqual(['ClipJob']);
    await stop();
    expect(clients[0]!.ended).toBe(true);
  });

  it('reconnects after the connection drops', async () => {
    const { clients, factory } = fakeClients();
    const events: string[] = [];
    const stop = listenForWork(() => undefined, { env, clientFactory: factory, reconnectMs: 10, log: (e) => events.push(String(e['event'])) })!;
    await wait(5);
    clients[0]!.emit('error', new Error('connection reset'));
    await wait(30);
    expect(clients.length).toBe(2);
    expect(clients[1]!.queries).toEqual(['LISTEN clip_work']);
    expect(events).toContain('WORK_NOTIFY_ERROR');
    await stop();
  });

  it('stays off for SQLite, when switched off, and loads the real pg client otherwise', async () => {
    expect(listenForWork(() => undefined, { env: { DATABASE_URL: 'file:./dev.db' } })).toBeNull();
    expect(listenForWork(() => undefined, { env: { ...env, WORK_NOTIFY: 'off' } })).toBeNull();
    // The bundled pg driver loads and tries to connect (nothing listens on port 1, so it reports an error).
    const events: string[] = [];
    const stop = listenForWork(() => undefined, { env: { DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/app' }, reconnectMs: 60_000, log: (e) => events.push(String(e['event'])) })!;
    for (let i = 0; i < 50 && !events.length; i++) await wait(20);
    expect(events).toContain('WORK_NOTIFY_ERROR');
    await stop();
  });

  it('wakes idle worker slots at once instead of after their poll interval', async () => {
    let polls = 0;
    const none = { findMany: async () => { polls++; return []; } };
    const prisma = { workspace: none, channelVideo: none, clipJob: none, publishPost: none, clipVersion: none } as unknown as PrismaClient;
    const storage = { endpoint: 'https://s', bucket: 'b', accessKeyId: 'k', secretAccessKey: 's', region: 'r' } as S3StorageConfig;
    const pool = startWorkerPool({ prisma, storage, concurrency: 1, idleMs: 60_000 });
    await wait(30);
    const before = polls;
    pool.wake();
    await wait(30);
    expect(polls).toBeGreaterThan(before);
    await pool(1_000);
  });
});

describe('CPU and token budgets', () => {
  it('splits encoder threads across concurrent tasks unless set explicitly', () => {
    expect(encoderThreads({}, 8)).toBeNull();
    expect(encoderThreads({ WORKER_CONCURRENCY: '1' }, 8)).toBeNull();
    expect(encoderThreads({ WORKER_CONCURRENCY: '3' }, 8)).toBe(2);
    expect(encoderThreads({ WORKER_CONCURRENCY: '2' }, 16)).toBe(8);
    expect(encoderThreads({ WORKER_CONCURRENCY: '4', CLIP_FFMPEG_THREADS: '6' }, 16)).toBe(6);
  });

  it('caps every model answer and never sends intros or sign-offs to the model', async () => {
    const caps: (number | undefined)[] = [];
    const texts: string[] = [];
    const cues = Array.from({ length: 300 }, (_, i) => ({
      startSec: i * 4, endSec: i * 4 + 3.6,
      text: i < 20 ? 'Thanks so much for watching, subscribe and see you next time.' : `The striker scored goal number ${i} in the match.`,
    }));
    await discoverHighlights({
      cues, durationSec: 1200, pauses: [], band: { minSec: 10, targetSec: 24, maxSec: 60 }, score: () => 50, maxResults: 5, markers: {},
      tier: 'PRO', judge: { baseUrl: 'https://x', apiKey: 'k', fastModel: 'f', judgeModel: 'j' },
      chat: async (_model, messages, maxTokens) => {
        caps.push(maxTokens);
        // Candidates scored in the shortlist (deep evaluation still shows surrounding lines as context).
        if (messages[0]!.content.startsWith('You judge candidate')) texts.push(messages[1]!.content);
        return '{}';
      },
    });
    expect(caps.length).toBeGreaterThan(0);
    expect(caps.every((c) => typeof c === 'number' && c > 0)).toBe(true);
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.some((t) => /subscribe/i.test(t))).toBe(false);
  });
});
