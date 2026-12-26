/** Long recordings are checked about an hour at a time (run-parts.ts). */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { prismaClientFor } from '../db.js';
import { nextStretch, partProgress } from '../engines/editing/replays.js';
import type { AnalysisOutcome, AnalysisRequest } from '../engines/editing/recording-analysis.js';
import { checkedSpans, coveredSec, LONGEST_PART_SEC, mergeParts, nextPart, parseRunParts, partsOf, uncheckedStretches } from '../engines/editing/run-parts.js';
import { analyzeSource, readySources } from '../engines/editing/source-automation.js';
import type { S3StorageConfig } from '../integrations/storage.js';

const H = 3600;

describe('splitting a recording', () => {
  it('covers it exactly, in parts of about an hour, with no tiny last one', () => {
    for (const length of [60, H, LONGEST_PART_SEC, LONGEST_PART_SEC + 1, 2 * H, 5 * H + 1234, 24 * H]) {
      const parts = partsOf({ startSec: 100, endSec: 100 + length });
      expect(parts[0]!.startSec).toBe(100);
      expect(parts.at(-1)!.endSec).toBe(100 + length);
      parts.slice(1).forEach((part, i) => expect(part.startSec).toBe(parts[i]!.endSec));
      if (parts.length > 1) for (const part of parts) expect(part.endSec - part.startSec).toBeGreaterThanOrEqual(0.74 * H);
      for (const part of parts) expect(part.endSec - part.startSec).toBeLessThanOrEqual(LONGEST_PART_SEC);
    }
    expect(partsOf({ startSec: 0, endSec: LONGEST_PART_SEC })).toHaveLength(1);
    expect(partsOf({ startSec: 0, endSec: 5 * H })).toHaveLength(5);
  });

  it('starts where viewers reacted most, and finishes a part it began first', () => {
    const parts = partsOf({ startSec: 0, endSec: 4 * H });
    expect(nextPart(parts, { paid: [], done: [] })).toEqual(parts[0]);
    expect(nextPart(parts, { paid: [], done: [] }, [2 * H + 1, 2 * H + 5, 10])).toEqual(parts[2]);
    expect(nextPart(parts, { paid: [parts[1]!], done: [] }, [2 * H + 1])).toEqual(parts[1]);
    expect(nextPart(parts, { paid: parts, done: parts })).toBeNull();
  });

  it('knows what is left', () => {
    expect(coveredSec({ startSec: 0, endSec: 10 }, [{ startSec: 2, endSec: 6 }, { startSec: 4, endSec: 20 }])).toBe(8);
    expect(uncheckedStretches(5 * H, [{ startSec: H, endSec: 2 * H }])).toEqual([{ startSec: 0, endSec: H }, { startSec: 2 * H, endSec: 5 * H }]);
    expect(uncheckedStretches(H + 60, [{ startSec: 0, endSec: H }])).toEqual([]);
    expect(checkedSpans({ analysisCostJson: '{"a":1}', durationSec: 2 * H })).toEqual([{ startSec: 0, endSec: 2 * H }]);
    expect(parseRunParts('nonsense')).toEqual({ paid: [], done: [] });
    const video = { analysisCostJson: '{"a":1}', partsJson: null, durationSec: 5 * H, segmentStartSec: 0, segmentEndSec: H, detectionStatus: 'CLIPPED', planHold: null };
    expect(nextStretch(video)).toEqual({ startSec: H, endSec: 5 * H });
    expect(nextStretch({ ...video, detectionStatus: 'DETECTED' })).toBeNull();
    expect(nextStretch({ ...video, planHold: 'ANALYSIS_HOURS' })).toBeNull();
  });

  it('joins the transcripts of the parts, replacing a part checked twice', () => {
    const cue = (startSec: number, text: string) => ({ startSec, endSec: startSec + 5, text });
    const one = { durationSec: 2 * H, cues: [cue(10, 'a')], peaks: [12], segment: { startSec: 0, endSec: H } };
    const two = { durationSec: 2 * H, cues: [cue(H + 10, 'b')], peaks: [H + 12], segment: { startSec: H, endSec: 2 * H } };
    const both = mergeParts<typeof one & { segment?: { startSec: number; endSec: number } }>(two, one, one.segment);
    expect(both.cues.map((c) => c.text)).toEqual(['a', 'b']);
    expect(both.peaks).toEqual([12, H + 12]);
    expect(both.segment).toBeUndefined();
    expect(mergeParts(both, { ...two, cues: [cue(H + 20, 'c')] }, two.segment).cues.map((c) => c.text)).toEqual(['a', 'c']);
  });
});

const DB_PATH = join(process.cwd(), 'data', `test-run-parts-${process.pid}.db`);
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const storage: S3StorageConfig = { endpoint: 'https://storage.example', bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'us-east-1' };
const TEXTS = [
  'Okay, this is the play that won the whole tournament, because nobody saw the flank coming at all.',
  'Wait, listen, the reason this worked is simple: we saved the ultimate for the very last fight.',
  'I never told anyone this story, but my first stream had two viewers and one was my mother.',
  'The biggest mistake new players make is buying armor first, and here is exactly why that loses.',
  'No way, that shot bounced off the wall twice and still hit him, how is that even possible?',
];

describe('a long recording runs part by part', () => {
  let prisma: PrismaClient;
  beforeAll(async () => {
    rmSync(DB_PATH, { force: true });
    const cli = createRequire(import.meta.url).resolve('prisma/build/index.js');
    const schema = fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url));
    const sql = execFileSync(process.execPath, [cli, 'migrate', 'diff', '--from-empty', '--to-schema', schema, '--script'],
      { encoding: 'utf8', env: { ...process.env, DATABASE_URL: DB_URL } });
    mkdirSync(dirname(DB_PATH), { recursive: true });
    const database = new DatabaseSync(DB_PATH);
    try { database.exec(sql); } finally { database.close(); }
    prisma = prismaClientFor(DB_URL);
    await prisma.$connect();
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => { await prisma?.$disconnect(); rmSync(DB_PATH, { force: true }); });

  let n = 0;
  async function recording(planTier: string, more: { durationSec?: number; analysisSecondsUsed?: number } = {}) {
    n += 1;
    const workspace = await prisma.workspace.create({ data: { name: 'w', slug: `parts-${n}`, planTier, monthlyClipLimit: planTier === 'FREE' ? 10 : 100,
      analysisSecondsUsed: more.analysisSecondsUsed ?? 0 } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: `s${n}`, displayName: 'Streamer', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/streamer' } });
    const source = await prisma.channelVideo.create({ data: { workspaceId: workspace.id, creatorId: creator.id, externalVideoId: `90000${n}`, title: 'Long stream',
      videoUrl: `https://www.twitch.tv/videos/90000${n}`, durationSec: more.durationSec ?? 5 * H, detectionStatus: 'DETECTED', detectionSource: 'PASTED_REPLAY', requestedAt: new Date() } });
    return { workspace, source };
  }
  /** A stream with one moment ten minutes into every hour, and storage that keeps what is written. */
  function stream(durationSec: number, quietHours: number[] = []) {
    const stored = new Map<string, string>();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const key = new URL(String(input)).pathname;
      if (init?.method === 'PUT') { stored.set(key, String(init.body)); return new Response(null, { status: 200 }); }
      const body = stored.get(key) ?? (key.includes('shared/recordings') ? shared.get([...shared.keys()].find((span) => key.includes(span)) ?? '') : null);
      return body ? new Response(body) : new Response(null, { status: 404 });
    });
    // The analyzer's own transcripts, one per part (sharedAnalysisId: id@start-end), or one for the whole recording.
    const shared = new Map<string, string>();
    const requests: AnalysisRequest[] = [];
    const analyzer = async (request: AnalysisRequest): Promise<AnalysisOutcome> => {
      requests.push(request);
      if (!request.segment && durationSec > request.maxRecordingSec) return { status: 'TOO_LONG', durationSec };
      const { startSec, endSec } = request.segment ?? { startSec: 0, endSec: durationSec };
      const hours = [0, 1, 2, 3, 4].filter((h) => h * H + 600 >= startSec && h * H + 600 < Math.min(endSec, durationSec) && !quietHours.includes(h));
      const cues = hours.map((h) => ({ startSec: h * H + 600, endSec: h * H + 624, text: TEXTS[h]! }));
      shared.set(request.segment ? `${startSec}-${endSec}/` : 'transcript.json', JSON.stringify({ durationSec, mediaUrl: request.videoUrl, cues, ...(request.segment ? { segment: request.segment } : {}),
        highlights: cues.map((cue) => ({ startSec: cue.startSec, endSec: cue.endSec, transcript: cue.text, rank: 40, contentType: 'CONVERSATION', cues: [{ startSec: 0, endSec: 24, text: cue.text }] })) }));
      return { status: 'READY', cost: { transcriptSource: 'WHISPER', recordingSec: endSec - startSec, wallSec: 9 } as never };
    };
    return { analyzer, requests, stored };
  }
  const row = (id: string) => prisma.channelVideo.findUniqueOrThrow({ where: { id } });
  const used = async (id: string) => (await prisma.workspace.findUniqueOrThrow({ where: { id } })).analysisSecondsUsed;

  it('clips all of a 5-hour stream on Starter, an hour a run, charging each hour once', async () => {
    const { workspace, source } = await recording('STARTER');
    const { analyzer, requests, stored } = stream(5 * H);
    for (let hour = 1; hour <= 5; hour++) {
      expect(await analyzeSource(prisma, source.id, storage, analyzer)).toBe(true);
      expect(await used(workspace.id)).toBe(hour * H);
      expect(await prisma.clipJob.count({ where: { sourceVideoId: source.id } })).toBe(hour);
      const now = await row(source.id);
      expect(partProgress(now)).toEqual({ done: hour, total: 5 });
      expect(now.detectionStatus).toBe(hour < 5 ? 'DETECTED' : 'PROCESSING');
      // Between two parts it waits its turn like any other recording.
      expect((await readySources(prisma, workspace.id)).length).toBe(hour < 5 ? 1 : 0);
    }
    expect(requests.map((request) => request.segment?.startSec)).toEqual([0, H, 2 * H, 3 * H, 4 * H]);
    expect((await row(source.id)).clipJobId).not.toBeNull();
    // What reads the recording's transcript sees all of it.
    const { objectKey } = await prisma.transcript.findUniqueOrThrow({ where: { channelVideoId: source.id } });
    const whole = JSON.parse([...stored].find(([key]) => key.endsWith(objectKey))![1]) as { cues: unknown[]; segment?: unknown };
    expect(whole.cues).toHaveLength(5);
    expect(whole.segment).toBeUndefined();
    expect(await analyzeSource(prisma, source.id, storage, analyzer)).toBe(false);
  });

  it('measures a stream of unknown length first, at no charge', async () => {
    const { workspace, source } = await recording('STARTER', { durationSec: 0 });
    const { analyzer, requests } = stream(3 * H);
    await analyzeSource(prisma, source.id, storage, analyzer);
    expect(await row(source.id)).toMatchObject({ durationSec: 3 * H, detectionStatus: 'DETECTED', planHold: null, segmentStartSec: null });
    expect(await used(workspace.id)).toBe(0);
    for (let i = 0; i < 3; i++) await analyzeSource(prisma, source.id, storage, analyzer);
    expect(await used(workspace.id)).toBe(3 * H);
    expect(requests).toHaveLength(4);
    expect(await prisma.clipJob.count({ where: { sourceVideoId: source.id } })).toBe(3);
  });

  it('clips as far as the month goes, then waits with its clips kept', async () => {
    const { workspace, source } = await recording('STARTER', { analysisSecondsUsed: 38 * H });
    const { analyzer } = stream(5 * H);
    for (let i = 0; i < 3; i++) await analyzeSource(prisma, source.id, storage, analyzer);
    expect(await used(workspace.id)).toBe(40 * H);
    const held = await row(source.id);
    expect(held).toMatchObject({ detectionStatus: 'SKIPPED', planHold: 'ANALYSIS_HOURS', durationSec: 5 * H });
    expect(held.automationError).toContain('3 hours of this recording are left');
    expect(await prisma.clipJob.count({ where: { sourceVideoId: source.id } })).toBe(2);
    // More room: it goes on where it stopped.
    await prisma.workspace.update({ where: { id: workspace.id }, data: { planTier: 'PRO', monthlyClipLimit: 500 } });
    await prisma.channelVideo.update({ where: { id: source.id }, data: { detectionStatus: 'DETECTED', planHold: null, nextAutomationAttemptAt: null } });
    for (let i = 0; i < 3; i++) await analyzeSource(prisma, source.id, storage, analyzer);
    expect(await used(workspace.id)).toBe(43 * H);
    expect(await row(source.id)).toMatchObject({ detectionStatus: 'PROCESSING', planHold: null });
  });

  it('ends well when only some hours have a moment, or none does', async () => {
    const some = await recording('STARTER', { durationSec: 3 * H });
    const a = stream(3 * H, [1, 2]);
    for (let i = 0; i < 3; i++) await analyzeSource(prisma, some.source.id, storage, a.analyzer);
    expect(await row(some.source.id)).toMatchObject({ detectionStatus: 'PROCESSING', automationError: null, clipJobId: expect.any(String) });
    vi.restoreAllMocks();
    const none = await recording('STARTER', { durationSec: 3 * H });
    const b = stream(3 * H, [0, 1, 2]);
    for (let i = 0; i < 3; i++) await analyzeSource(prisma, none.source.id, storage, b.analyzer);
    expect(await row(none.source.id)).toMatchObject({ detectionStatus: 'SKIPPED', planHold: null, clipJobId: null, automationError: expect.stringContaining('No moment') });
    expect(await used(none.workspace.id)).toBe(3 * H);
  });

  it('gives Free one hour a run, and the next one only when it is asked for', async () => {
    const { workspace, source } = await recording('FREE');
    const { analyzer, requests } = stream(5 * H);
    await analyzeSource(prisma, source.id, storage, analyzer);
    if ((await row(source.id)).detectionStatus === 'DETECTED') await analyzeSource(prisma, source.id, storage, analyzer);
    const first = await row(source.id);
    expect(first).toMatchObject({ detectionStatus: 'PROCESSING', segmentStartSec: 0, segmentEndSec: H });
    expect(await used(workspace.id)).toBe(H);
    expect(requests.at(-1)?.segment).toEqual({ startSec: 0, endSec: H });
    expect(nextStretch(first)).toEqual({ startSec: H, endSec: 5 * H });
    expect(partProgress(first)).toBeNull();
    // What "Clip the next hour" does (POST /api/v1/replays/:id/next).
    await prisma.channelVideo.update({ where: { id: source.id }, data: { segmentStartSec: H, segmentEndSec: 2 * H, clipJobId: null, detectionStatus: 'DETECTED', nextAutomationAttemptAt: null } });
    await analyzeSource(prisma, source.id, storage, analyzer);
    expect(await used(workspace.id)).toBe(2 * H);
    expect(await prisma.clipJob.count({ where: { sourceVideoId: source.id } })).toBe(2);
    expect(nextStretch(await row(source.id))).toEqual({ startSec: 2 * H, endSec: 5 * H });
  });

  it('checks a short recording in one go, as before', async () => {
    const { workspace, source } = await recording('STARTER', { durationSec: H });
    const { analyzer, requests } = stream(H);
    await analyzeSource(prisma, source.id, storage, analyzer);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.segment ?? null).toBeNull();
    expect(await used(workspace.id)).toBe(H);
    expect(await row(source.id)).toMatchObject({ detectionStatus: 'PROCESSING' });
  });
});
