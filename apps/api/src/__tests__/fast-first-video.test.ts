import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import type { S3StorageConfig } from '../integrations/storage.js';
import { analyzeSource } from '../engines/editing/source-automation.js';
import type { AnalysisRequest } from '../engines/editing/recording-analysis.js';
import { bookFastFirstVideo, FAST_FIRST_EVENT, freeTranscriptionHours } from '../services/fast-first-video.js';

const DB_PATH = join(process.cwd(), 'data', 'test-fast-first-video.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const storage: S3StorageConfig = { endpoint: 'https://storage.example', bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'us-east-1' };

describe('Hosted transcription for a Free workspace\'s first video', () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    rmSync(DB_PATH, { force: true });
    const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
    const schema = fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url));
    const sql = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema', schema, '--script'],
      { encoding: 'utf8', env: { ...process.env, DATABASE_URL: DB_URL } });
    mkdirSync(dirname(DB_PATH), { recursive: true });
    const database = new DatabaseSync(DB_PATH);
    try { database.exec(sql); } finally { database.close(); }
    prisma = prismaClientFor(DB_URL);
    await prisma.$connect();
  });

  beforeEach(async () => {
    vi.stubEnv('TRANSCRIPTION_API_URL', 'https://asr.example/v1');
    vi.stubEnv('TRANSCRIPTION_API_KEY', 'test-key-1');
    vi.stubEnv('FREE_TRANSCRIPTION_HOURS', '10');
    await prisma.conversionEvent.deleteMany({ where: { eventName: FAST_FIRST_EVENT } });
  });

  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  afterAll(async () => {
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  let n = 0;
  async function workspaceWithVideos(planTier = 'FREE', videos = 1) {
    const id = `first${++n}`;
    const workspace = await prisma.workspace.create({ data: { name: id, slug: id, planTier } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: id, displayName: id, platform: 'TWITCH', channelUrl: `https://www.twitch.tv/${id}` },
    });
    const sources = [];
    for (let i = 0; i < videos; i++) sources.push(await prisma.channelVideo.create({
      data: { workspaceId: workspace.id, creatorId: creator.id, externalVideoId: `v${n}${i}`, title: 'Stream', durationSec: 3600,
        videoUrl: `https://www.twitch.tv/videos/${n}${i}`, publishedAt: new Date(), detectionStatus: 'DETECTED', requestedAt: new Date() },
    }));
    return { workspaceId: workspace.id, sources };
  }
  const book = (workspaceId: string, sourceId: string, more: object = {}) =>
    bookFastFirstVideo(prisma, { workspaceId, sourceId, planTier: 'FREE', asked: true, lengthSec: 3600, ...more });
  const booked = async () => (await prisma.conversionEvent.findMany({ where: { eventName: FAST_FIRST_EVENT } }))
    .map((row) => (JSON.parse(row.metadataJson) as { sec: number }).sec);

  it('reads the monthly limit, and never turns a typo into an open budget', () => {
    expect(freeTranscriptionHours({})).toBe(250);
    expect(freeTranscriptionHours({ FREE_TRANSCRIPTION_HOURS: '0' })).toBe(0);
    expect(freeTranscriptionHours({ FREE_TRANSCRIPTION_HOURS: 'lots' })).toBe(0);
  });

  it('books only a first video someone asked for, on Free, with the service set up', async () => {
    const { workspaceId, sources: [source] } = await workspaceWithVideos();
    expect(await book(workspaceId, source!.id, { planTier: 'STARTER' })).toBeNull();
    expect(await book(workspaceId, source!.id, { asked: false })).toBeNull();
    vi.stubEnv('TRANSCRIPTION_API_KEY', '');
    expect(await book(workspaceId, source!.id)).toBeNull();
    expect(await booked()).toEqual([]);
  });

  it('counts what was sent, and nothing when nothing was', async () => {
    const { workspaceId, sources: [first, second] } = await workspaceWithVideos('FREE', 2);
    const unused = await book(workspaceId, first!.id);
    expect(unused!.budgetSec).toBe(4680);
    expect(await booked()).toEqual([4680]);
    await unused!.settle();
    expect(await booked()).toEqual([]);

    const used = await book(workspaceId, first!.id);
    used!.add(100.2);
    used!.add(50);
    await used!.settle();
    expect(await booked()).toEqual([151]);
    // The rest of the same video still counts as the first one; another video does not, even once the first is deleted.
    const rest = await book(workspaceId, first!.id);
    expect(rest).not.toBeNull();
    await rest!.settle();
    await prisma.channelVideo.delete({ where: { id: first!.id } });
    expect(await book(workspaceId, second!.id)).toBeNull();
  });

  it('lets one of two videos through when both start at the same moment', async () => {
    const { workspaceId, sources } = await workspaceWithVideos('FREE', 2);
    const both = await Promise.all(sources.map((source) => book(workspaceId, source.id, { lengthSec: 60 })));
    expect(both.filter(Boolean).length).toBeLessThanOrEqual(1);
    expect((await booked()).length).toBe(both.filter(Boolean).length);
  });

  it('is not for someone who already had a video analysed', async () => {
    const { workspaceId, sources: [first, second] } = await workspaceWithVideos('FREE', 2);
    await prisma.channelVideo.update({ where: { id: first!.id }, data: { analysisCostJson: '{"recordingSec":10}' } });
    expect(await book(workspaceId, second!.id)).toBeNull();
  });

  it('stops at the monthly limit for everyone together, and last month does not count', async () => {
    const a = await workspaceWithVideos();
    const b = await workspaceWithVideos();
    expect(await book(a.workspaceId, a.sources[0]!.id, { lengthSec: 7 * 3600 })).not.toBeNull();
    expect(await book(b.workspaceId, b.sources[0]!.id)).toBeNull();
    expect(await booked()).toEqual([7 * 1.3 * 3600]);
    await prisma.conversionEvent.updateMany({ where: { eventName: FAST_FIRST_EVENT }, data: { createdAt: new Date(Date.now() - 40 * 86_400_000) } });
    expect(await book(b.workspaceId, b.sources[0]!.id)).not.toBeNull();
  });

  it('asks the analyzer for the hosted service on the first video only, and counts it even when the analysis fails', async () => {
    const { sources: [first, second] } = await workspaceWithVideos('FREE', 2);
    const seen: (boolean | undefined)[] = [];
    const analyzer = async (request: AnalysisRequest) => {
      seen.push(request.fastTranscription);
      request.onHostedAudio?.(600);
      throw new Error('ffmpeg failed');
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 404 }));
    await prisma.channelVideo.update({ where: { id: first!.id }, data: { durationSec: 0 } }); // Length not known yet.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await analyzeSource(prisma, first!.id, storage, analyzer as never).catch(() => undefined);
    await analyzeSource(prisma, second!.id, storage, analyzer as never).catch(() => undefined);
    expect(seen).toEqual([true, undefined]);
    expect(await booked()).toEqual([600]);
  });
});
