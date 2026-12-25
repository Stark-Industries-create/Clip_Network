import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { SAAS_PLANS } from '@clip-network/shared';
import type { S3StorageConfig } from '../integrations/storage.js';
import type { AnalysisOutcome, AnalysisRequest } from '../engines/editing/recording-analysis.js';
import { analyzeSource, readySources } from '../engines/editing/source-automation.js';
import { bestPerStretch, captionFirstPassRefines, contiguousRuns, firstPassTopWindows, firstPassWindows, firstPassWorthIt, MAX_LOCAL_REFINES, refinedCacheName, refinesNeeded, withoutMadeOverlaps } from '../engines/editing/first-pass.js';

const RUNS = { numRuns: 300 };

describe('first pass: pure rules', () => {
  it('runs only when the whole scan would take four or more rounds, and then on a few windows', () => {
    expect(firstPassWorthIt(15, 4)).toBe(false);
    expect(firstPassWorthIt(16, 4)).toBe(true);
    expect(firstPassTopWindows(8)).toBe(4);
    expect(firstPassWindows([9, 3, 4, 20, 10], 2)).toEqual({ first: [9, 3, 4, 10], later: [20] });
    fc.assert(fc.property(fc.uniqueArray(fc.nat(300), { minLength: 1, maxLength: 240 }), fc.integer({ min: 1, max: 32 }), (ranked, processes) => {
      const top = firstPassTopWindows(processes);
      const { first, later } = firstPassWindows(ranked, top);
      // Every eligible window is in exactly one pass, each pass keeps the ranking order.
      expect([...first, ...later].sort((a, b) => a - b)).toEqual([...ranked].sort((a, b) => a - b));
      expect(first).toEqual(ranked.filter((i) => first.includes(i)));
      // The best ranked windows come first, with at most two neighbours each: a small part of a long scan.
      for (const best of ranked.slice(0, top)) expect(first).toContain(best);
      expect(first.length).toBeLessThanOrEqual(3 * top);
      if (firstPassWorthIt(ranked.length, processes)) expect(first.length).toBeLessThanOrEqual(Math.ceil(0.75 * ranked.length) + 2);
    }), RUNS);
  });

  it('splits windows into ordered runs of consecutive indices', () => {
    expect(contiguousRuns([3, 4, 9, 5])).toEqual([[3, 4, 5], [9]]);
    fc.assert(fc.property(fc.array(fc.nat(200), { maxLength: 80 }), (indices) => {
      const runs = contiguousRuns(indices);
      expect(runs.flat()).toEqual([...new Set(indices)].sort((a, b) => a - b));
      for (const run of runs) run.forEach((value, i) => { if (i) expect(value).toBe(run[i - 1]! + 1); });
      runs.slice(1).forEach((run, i) => expect(run[0]!).toBeGreaterThan(runs[i]!.at(-1)! + 1));
    }), RUNS);
  });

  it('keeps each pick inside its own stretch, at most the limit, best first, none overlapping', () => {
    fc.assert(fc.property(fc.array(fc.nat(60), { maxLength: 20 }), fc.integer({ min: 1, max: 4 }),
      fc.array(fc.tuple(fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.nat(100)), { maxLength: 30 }),
      (indices, limit, shape) => {
        const runs = contiguousRuns(indices);
        const windowSec = 120;
        const durationSec = 61 * windowSec;
        const stretches: [number, number][] = [];
        let n = 0;
        const picks = bestPerStretch(runs, windowSec, durationSec, (from, to) => {
          stretches.push([from, to]);
          if (!shape.length) return null;
          const [a, b, rank] = shape[n++ % shape.length]!;
          const start = from + Math.min(a, b) * (to - from);
          return { startSec: start, endSec: Math.max(start + 1e-3, from + Math.max(a, b) * (to - from)), rank };
        }, limit);
        expect(picks.length).toBeLessThanOrEqual(limit);
        for (const pick of picks) expect(stretches.some(([from, to]) => pick.startSec >= from && pick.endSec <= to + 1e-3)).toBe(true);
        picks.slice(1).forEach((pick, i) => expect(pick.rank).toBeLessThanOrEqual(picks[i]!.rank));
        for (const [i, a] of picks.entries()) for (const b of picks.slice(i + 1)) expect(a.startSec < b.endSec && b.startSec < a.endSec).toBe(false);
      }), RUNS);
  });

  it('drops moments that overlap a made clip, keeping identical ranges', () => {
    fc.assert(fc.property(
      fc.array(fc.tuple(fc.nat(1000), fc.integer({ min: 1, max: 60 })), { maxLength: 20 }),
      fc.array(fc.tuple(fc.nat(1000), fc.integer({ min: 1, max: 60 })), { maxLength: 5 }),
      (moments, clips) => {
        const highlights = moments.map(([start, length]) => ({ startSec: start, endSec: start + length }));
        const made = clips.map(([start, length]) => ({ startSec: start, endSec: start + length }));
        const kept = withoutMadeOverlaps(highlights, made);
        for (const highlight of highlights) {
          const same = made.some((clip) => clip.startSec === highlight.startSec && clip.endSec === highlight.endSec);
          const overlaps = made.some((clip) => highlight.startSec < clip.endSec && clip.startSec < highlight.endSec);
          expect(kept.includes(highlight)).toBe(same || !overlaps);
        }
      }), RUNS);
  });
});

const DB_PATH = join(process.cwd(), 'data', `test-first-pass-${process.pid}.db`);
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const storage: S3StorageConfig = { endpoint: 'https://storage.example', bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'us-east-1' };

describe('first pass: a long caption-less recording gets its first clips before the full analysis', () => {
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

  afterEach(() => vi.restoreAllMocks());

  afterAll(async () => {
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  const line = (startSec: number, text: string) => ({ startSec, endSec: startSec + 24, text });
  const moment = (startSec: number, text: string, rank: number) => ({
    startSec, endSec: startSec + 24, transcript: text, rank, contentType: 'CONVERSATION',
    cues: [{ startSec: 0, endSec: 24, text }],
  });
  const A = 'Okay, this is the play that won the whole tournament, because nobody saw the flank coming at all.';
  const B = 'Wait, listen, the reason this worked is simple: we saved the ultimate for the very last fight.';

  it('makes the first clips from a first pass, then adds the rest without overlaps or a second charge', async () => {
    const workspace = await prisma.workspace.create({ data: { name: 'tw', slug: `tw-${Date.now()}`, planTier: 'PRO', monthlyClipLimit: 50 } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: `tw${Date.now()}`, displayName: 'Streamer', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/streamer' },
    });
    const source = await prisma.channelVideo.create({
      data: { workspaceId: workspace.id, creatorId: creator.id, externalVideoId: '2944697080', title: 'Long stream',
        runStyleJson: JSON.stringify({editingStyleId:'builtin:studio-context',layout:'CENTER_CROP_9_16'}),
        videoUrl: 'https://www.twitch.tv/videos/2944697080', durationSec: 0, detectionStatus: 'DETECTED' },
    });
    const durationSec = 4 * 3600;
    // What the analyzer "stored": only the shared analysis is readable; the workspace's own transcript does not exist.
    let stored: unknown = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      String(input).includes('shared/recordings') && stored ? Response.json(stored) : new Response(null, { status: 404 }));

    const first = { durationSec, mediaUrl: source.videoUrl, cues: [line(3600, A)], highlights: [moment(3600, A, 40)] };
    const requests: AnalysisRequest[] = [];
    const firstPass = vi.fn(async (request: AnalysisRequest): Promise<AnalysisOutcome> => {
      requests.push(request);
      stored = first;
      return { status: 'READY', cost: { transcriptSource: 'WHISPER', recordingSec: durationSec, wallSec: 90 } as never, partial: true };
    });
    expect(await analyzeSource(prisma, source.id, storage, firstPass)).toBe(true);
    expect(requests[0]).toMatchObject({ firstPass: true });

    // The first clip exists and waits for its render; the recording is back in the queue for the rest.
    const early = await prisma.clipJob.findMany({ where: { sourceVideoId: source.id } });
    expect(early).toHaveLength(1);
    expect(early[0]?.editingStyleId).toBe('builtin:studio-context');
    expect(JSON.parse(early[0]!.styleJson!).motion.contextPanels).toBe(true);
    expect(early[0]).toMatchObject({ startSec: 3600, executionStatus: 'QUEUED' });
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } }))
      .toMatchObject({ detectionStatus: 'DETECTED', clipJobId: null, analysisStartedAt: null, nextAutomationAttemptAt: null });
    expect((await readySources(prisma, workspace.id)).map((row) => row.id)).toContain(source.id);
    expect(await prisma.recordingAnalysis.findFirstOrThrow({ where: { externalVideoId: '2944697080' } })).toMatchObject({ status: 'PARTIAL' });
    // Charged once, for the whole recording.
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).analysisSecondsUsed).toBe(durationSec);
    // Even with no hours left this month, the second pass of an already charged recording runs.
    await prisma.workspace.update({ where: { id: workspace.id }, data: { analysisSecondsUsed: SAAS_PLANS.PRO.monthlyAnalysisHours * 3600 } });

    // The full analysis finds the same moment a little wider, and another one.
    const full = { durationSec, mediaUrl: source.videoUrl, cues: [line(3598, A), line(7200, B)],
      highlights: [{ ...moment(3598, A, 50), endSec: 3626 }, moment(7200, B, 45)] };
    const secondPass = vi.fn(async (request: AnalysisRequest): Promise<AnalysisOutcome> => {
      requests.push(request);
      stored = full;
      return { status: 'READY', cost: { transcriptSource: 'WHISPER', recordingSec: durationSec, wallSec: 900 } as never };
    });
    expect(await analyzeSource(prisma, source.id, storage, secondPass)).toBe(true);
    expect(requests[1]?.firstPass).toBeFalsy();
    const clips = await prisma.clipJob.findMany({ where: { sourceVideoId: source.id }, orderBy: { startSec: 'asc' } });
    expect(clips.every(c => c.editingStyleId === 'builtin:studio-context')).toBe(true);
    expect(clips.map((clip) => clip.startSec)).toEqual([3600, 7200]);
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } }))
      .toMatchObject({ detectionStatus: 'PROCESSING', clipJobId: expect.any(String), analysisStartedAt: null });
    expect(await prisma.recordingAnalysis.findFirstOrThrow({ where: { externalVideoId: '2944697080' } })).toMatchObject({ status: 'READY' });
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).analysisSecondsUsed)
      .toBe(SAAS_PLANS.PRO.monthlyAnalysisHours * 3600);
    // Done: nothing more to analyse.
    expect(await analyzeSource(prisma, source.id, storage, secondPass)).toBe(false);
  });
});

describe('quick first pass on captioned recordings', () => {
  it('refines only the strongest moment when that saves at least two refines', () => {
    expect(captionFirstPassRefines(3, true)).toBe(1);
    expect(captionFirstPassRefines(7, true)).toBe(1);
    // Short recordings finish soon anyway, and a second pass is never a first pass.
    expect(captionFirstPassRefines(2, true)).toBeNull();
    expect(captionFirstPassRefines(7, false)).toBeNull();
  });

  it('refines one moment more than the clips the plan makes, never more than the recording has room for', () => {
    // 68 minutes: 14 clip slots. Free makes 3 clips of a recording on its own.
    expect(refinesNeeded(42, 14, 3)).toBe(4);
    expect(refinesNeeded(42, 14, null, null)).toBe(15);
    // On this server's own CPU a long stream on a paid plan stops at the ceiling, so it cannot hold the queue for hours.
    expect(refinesNeeded(42, 14, null)).toBe(MAX_LOCAL_REFINES);
    // A short recording has fewer slots than the plan's clips; a quiet one fewer moments.
    expect(refinesNeeded(9, 2, 3)).toBe(3);
    expect(refinesNeeded(1, 14, 3)).toBe(1);
  });

  it('keeps a refined moment under its span and model, so the second pass can reuse it', () => {
    expect(refinedCacheName(100.25, 160, 'ggml-base.en.bin')).toBe('refined/100250-160000-ggml-base.en.bin.json');
    expect(refinedCacheName(1, 2, 'a/b c')).toBe('refined/1000-2000-a_b_c.json');
  });
});
