import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { helpWindows, shareableMedia, shareScan, windowCues, windowSilences } from '../engines/editing/shared-scan.js';

const RUNS = { numRuns: 200 };

describe('shared scan: pure parts', () => {
  it('shares only media a helper can cut a window from', () => {
    expect(shareableMedia({ hlsUrl: 'https://d2nvs31859zcd8.cloudfront.net/v/audio_only/index.m3u8' }))
      .toEqual({ kind: 'hls', url: 'https://d2nvs31859zcd8.cloudfront.net/v/audio_only/index.m3u8', offsetSec: 0 });
    expect(shareableMedia({ mp4Url: 'https://rr3---sn.googlevideo.com/videoplayback?itag=139' }, 600)).toMatchObject({ kind: 'mp4', offsetSec: 600 });
    expect(shareableMedia({ hlsUrl: 'https://evil.example/a.m3u8', mp4Url: 'http://rr3.googlevideo.com/x' })).toBeNull();
    expect(shareableMedia({})).toBeNull();
  });

  it('gives each window its own silences, inside it, and moves its lines to recording time', () => {
    fc.assert(fc.property(
      fc.array(fc.tuple(fc.double({ min: 0, max: 7000, noNaN: true }), fc.double({ min: 0.01, max: 30, noNaN: true })), { maxLength: 40 }),
      fc.integer({ min: 0, max: 50 }), fc.integer({ min: 10, max: 300 }),
      (raw, index, length) => {
        const silences = raw.map(([start, len]) => ({ startSec: start, endSec: start + len }));
        const start = index * length;
        const local = windowSilences(silences, start, length);
        expect(local.length).toBe(silences.filter((s) => s.endSec > start && s.startSec < start + length).length);
        for (const s of local) {
          expect(s.startSec).toBeGreaterThanOrEqual(0);
          expect(s.endSec).toBeLessThanOrEqual(length);
          expect(s.endSec).toBeGreaterThan(s.startSec - 1e-9);
        }
      }), RUNS);
    expect(windowCues([{ startSec: 1, endSec: 2, text: 'hi', words: [{ startSec: 1, endSec: 2, text: 'hi' }] }] as never, 240))
      .toEqual([{ startSec: 241, endSec: 242, text: 'hi' }]);
  });
});

const DB_PATH = join(process.cwd(), 'data', `test-shared-scan-${process.pid}.db`);
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('shared scan: several workers transcribe one recording', () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    rmSync(DB_PATH, { force: true });
    const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
    const schema = fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url));
    const sql = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema-datamodel', schema, '--script'],
      { encoding: 'utf8', env: { ...process.env, DATABASE_URL: DB_URL } });
    mkdirSync(dirname(DB_PATH), { recursive: true });
    const database = new DatabaseSync(DB_PATH);
    try { database.exec(sql); } finally { database.close(); }
    prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('every window is transcribed exactly once between the leader and two helpers, and the leader reads the rest', async () => {
    const indices = Array.from({ length: 30 }, (_, i) => (i * 7) % 30);
    const byLeader: number[] = [];
    const byHelpers: number[] = [];
    const loaded: number[] = [];
    let leaderDone = false;
    const leader = shareScan({
      prisma, key: 'shared/recordings/twitch/1/auto', indices, done: new Set([3]), lanes: 2, pollMs: 5,
      transcribe: async (index) => { await pause(15); byLeader.push(index); },
      load: async (index) => { loaded.push(index); },
    }).finally(() => { leaderDone = true; });
    // Two other workers join while it runs, each with its own lanes, until the leader is done.
    const helper = async () => {
      while (!leaderDone) {
        const done = await helpWindows(prisma, 2, 3, async (window) => {
          expect(window.analysisKey).toBe('shared/recordings/twitch/1/auto');
          await pause(10);
          byHelpers.push(window.windowIndex);
        });
        if (!done) await pause(5);
      }
    };
    await Promise.all([leader, helper(), helper()]);
    const expected = indices.filter((i) => i !== 3).sort((a, b) => a - b);
    expect([...byLeader, ...byHelpers].sort((a, b) => a - b)).toEqual(expected);
    expect(byHelpers.length).toBeGreaterThan(0);
    expect([...loaded].sort((a, b) => a - b)).toEqual([...byHelpers].sort((a, b) => a - b));
    expect(await prisma.scanWindow.count()).toBe(0);
  });

  it('takes over a window whose helper stopped reporting', async () => {
    const key = 'shared/recordings/twitch/2/auto';
    const byLeader: number[] = [];
    const loaded: number[] = [];
    const leader = shareScan({
      prisma, key, indices: [0, 1, 2], done: new Set(), lanes: 1, pollMs: 5,
      transcribe: async (index) => { await pause(30); byLeader.push(index); },
      load: async (index) => { loaded.push(index); },
    });
    // While the leader works on window 0, a helper claims window 2 and dies: its lease runs out.
    await pause(10);
    const dead = await prisma.scanWindow.updateMany({ where: { analysisKey: key, windowIndex: 2, status: 'QUEUED' },
      data: { status: 'RUNNING', leaseUntil: new Date(Date.now() - 1000), owner: 'gone' } });
    expect(dead.count).toBe(1);
    await leader;
    expect([...byLeader].sort()).toEqual([0, 1, 2]);
    expect(loaded).toEqual([]);
  });

  it('a failed window goes back to the queue; a retry finishes without redoing finished windows', async () => {
    const key = 'shared/recordings/twitch/3/auto';
    const byLeader: number[] = [];
    await expect(shareScan({
      prisma, key, indices: [0, 1, 2], done: new Set(), lanes: 1, pollMs: 5,
      transcribe: async (index) => {
        if (index === 1) throw new Error('flaky');
        byLeader.push(index);
      },
      load: async () => undefined,
    })).rejects.toThrow('flaky');
    expect(await prisma.scanWindow.count({ where: { analysisKey: key } })).toBe(0);
    // The analysis is retried later (as the worker does): only the unfinished windows run.
    await shareScan({
      prisma, key, indices: [0, 1, 2], done: new Set(byLeader), lanes: 1, pollMs: 5,
      transcribe: async (index) => { byLeader.push(index); },
      load: async () => undefined,
    });
    expect([...byLeader].sort()).toEqual([0, 1, 2]);
  });
});
