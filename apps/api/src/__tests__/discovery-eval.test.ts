import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import {
  aggregate, compareSummaries, duplicateRate, evaluateRecording, matchMoments, ranked, temporalIoU,
} from '../services/discovery-metrics.js';
import { loadCases, parseCases, runEvaluation, type EvalCase } from '../services/discovery-eval.js';
import { weakLabelCases } from '../services/discovery-weak-labels.js';

const span = (startSec: number, endSec: number, score = 0, text?: string) => ({ startSec, endSec, score, text });

describe('Discovery metrics', () => {
  it('measures temporal overlap', () => {
    expect(temporalIoU({ startSec: 0, endSec: 10 }, { startSec: 5, endSec: 15 })).toBeCloseTo(5 / 15, 6);
    expect(temporalIoU({ startSec: 0, endSec: 10 }, { startSec: 10, endSec: 20 })).toBe(0);
    expect(temporalIoU({ startSec: 3, endSec: 9 }, { startSec: 3, endSec: 9 })).toBe(1);
  });

  it('matches one to one in rank order, so a second pick of a found moment never counts twice', () => {
    const labels = [{ startSec: 100, endSec: 130 }, { startSec: 500, endSec: 530 }];
    const order = ranked([span(101, 131, 9), span(102, 129, 8), span(500, 528, 7), span(900, 930, 6)]);
    expect(matchMoments(order, labels)).toEqual([
      { prediction: 0, label: 0, iou: expect.closeTo(29 / 31, 6) },
      { prediction: 2, label: 1, iou: expect.closeTo(28 / 30, 6) },
    ]);
  });

  it('scores recall, precision, boundaries, standalone moments and duplicates', () => {
    const labels = [
      { startSec: 100, endSec: 130, standalone: true }, { startSec: 500, endSec: 530, standalone: false }, { startSec: 2000, endSec: 2030 },
    ];
    const predictions = [span(102, 131, 9), span(103, 129, 8), span(497, 532, 7), span(900, 930, 6)];
    const m = evaluateRecording(labels, predictions, [1, 3]);
    expect(m.recallAt).toEqual({ 1: 0.333, 3: 0.667 });
    expect(m.precisionAt).toEqual({ 1: 1, 3: 0.667 });
    expect(m.startErrorSec).toBe(2.5);
    expect(m.endErrorSec).toBe(1.5);
    expect(m.standaloneRate).toBe(0.5);
    // The second pick repeats the first in time.
    expect(m.duplicateRate).toBe(0.333);
    expect(evaluateRecording(labels, [], [5])).toMatchObject({ recallAt: { 5: 0 }, startErrorSec: null, standaloneRate: null, duplicateRate: 0 });
  });

  it('counts a pick that says the same thing as a better one as a duplicate, even far apart', () => {
    const story = 'the time my landlord found the snake living inside the kitchen wall';
    expect(duplicateRate(ranked([span(0, 30, 2, story), span(3000, 3030, 1, `so ${story} again`), span(5000, 5030, 0, 'something else entirely different here today')])))
      .toBeCloseTo(1 / 3, 6);
  });

  it('averages recordings and judges changes against tolerances', () => {
    const a = evaluateRecording([{ startSec: 0, endSec: 10 }], [span(0, 10, 1)], [5]);
    const b = evaluateRecording([{ startSec: 0, endSec: 10 }, { startSec: 50, endSec: 60 }], [span(0, 12, 1)], [5]);
    expect(aggregate([a, b])).toMatchObject({ 'recall@5': 0.75, startErrorSec: 0, endErrorSec: 1 });
    const changes = compareSummaries(
      { 'recall@5': 0.5, startErrorSec: 4, duplicateRate: 0.1, old: 1 },
      { 'recall@5': 0.6, startErrorSec: 4.2, duplicateRate: 0.2, added: 1 },
    );
    const verdict = (metric: string) => changes.find((c) => c.metric === metric)?.verdict;
    expect(verdict('recall@5')).toBe('IMPROVED');
    // 0.2 s is within the boundary tolerance.
    expect(verdict('startErrorSec')).toBe('SAME');
    expect(verdict('duplicateRate')).toBe('REGRESSED');
    expect(verdict('old')).toBe('MISSING');
    expect(verdict('added')).toBe('NEW');
  });
});

describe('Discovery evaluation runner', () => {
  const caseOf = (over: Partial<EvalCase> = {}): EvalCase => ({
    id: 'c1', title: '', language: 'en', format: 'PODCAST', labelSource: 'HUMAN', negatives: [],
    labels: [{ startSec: 100, endSec: 122 }, { startSec: 400, endSec: 422 }], manifest: 'm.json', ...over,
  });
  const cue = (startSec: number, endSec: number, text: string) => ({ startSec, endSec, text });
  const highlight = (startSec: number, endSec: number, rank: number, text: string) => ({
    startSec, endSec, rank, transcript: text, contentType: 'COMMENTARY', cues: [cue(0, endSec - startSec, text)],
  });
  const manifest = {
    durationSec: 1200,
    cues: [cue(100, 122, 'The launch failed because nobody tested the payment page.'), cue(400, 422, 'So I told him the price was wrong and he laughed.')],
    highlights: [
      highlight(100, 122, 80, 'The launch failed because nobody tested the payment page.'),
      highlight(700, 722, 60, 'And then we went for lunch somewhere near the office.'),
    ],
    cost: { recordingSec: 1200, wallSec: 60, transcriptSource: 'CAPTIONS', rankedBy: 'LLM' },
  };

  it('validates cases files and resolves manifest paths next to the file', async () => {
    expect(() => parseCases({ version: 2, cases: [] })).toThrow('version must be 1');
    expect(() => parseCases({ version: 1, cases: [{ id: 'x', labels: [{ startSec: 5, endSec: 2 }] }] })).toThrow('endSec must be after startSec');
    expect(() => parseCases({ version: 1, cases: [{ id: 'x', labels: [{ startSec: 1, endSec: 2 }] }, { id: 'x', labels: [{ startSec: 1, endSec: 2 }] }] }))
      .toThrow('duplicate id x');
    expect(() => parseCases({ version: 1, cases: [{ id: 'x', format: 'VLOG', labels: [{ startSec: 1, endSec: 2 }] }] })).toThrow('format must be one of');
    const dir = join(process.cwd(), 'data', 'test-discovery-eval');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'cases.json');
    writeFileSync(file, JSON.stringify({ version: 1, cases: [{ id: 'a', manifest: 'manifests/a.json', labels: [{ startSec: 1, endSec: 2, standalone: true }] }] }));
    try {
      const [loaded] = await loadCases(file);
      expect(loaded).toMatchObject({ id: 'a', format: 'OTHER', labelSource: 'HUMAN', manifest: join(dir, 'manifests', 'a.json'), negatives: [] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('scores the candidate pool per case, keeps weak cases apart and reports cases it could not read', async () => {
    const report = await runEvaluation([
      caseOf(),
      caseOf({ id: 'weak', labelSource: 'WEAK', negatives: [{ startSec: 690, endSec: 730 }] }),
      caseOf({ id: 'missing', manifest: undefined }),
    ], { ks: [1, 2], readManifest: async () => manifest, now: new Date('2026-12-02T00:00:00Z') });
    expect(report.cases.find((c) => c.id === 'c1')).toMatchObject({
      metrics: { recallAt: { 1: 0.5, 2: 0.5 }, precisionAt: { 1: 1, 2: 0.5 }, startErrorSec: 0 },
      cost: { wallSec: 60, transcriptSource: 'CAPTIONS' },
    });
    expect(report.cases.find((c) => c.id === 'weak')!.rejectedPicked).toBe(1);
    expect(report.cases.find((c) => c.id === 'missing')!.error).toMatch(/No manifest file/);
    expect(report.summary).toMatchObject({ cases: 1, 'recall@1': 0.5, wallSecPerRecordingHour: 180 });
    expect(report.weakSummary).toMatchObject({ cases: 1 });
    expect(report.byFormat['PODCAST']).toMatchObject({ cases: 1 });
  });

  it('scores the discovery cascade on the same manifests, without a model when none is configured', async () => {
    const saved = { ...process.env };
    for (const key of Object.keys(process.env)) if (/^(DISCOVERY|HIGHLIGHT)_LLM|DISCOVERY_FAST_MODEL/.test(key)) delete process.env[key];
    try {
      const report = await runEvaluation([caseOf()], { mode: 'CASCADE', ks: [5], readManifest: async () => manifest });
      expect(report.mode).toBe('CASCADE');
      expect(report.cases[0]!.error).toBeUndefined();
    } finally {
      process.env = saved;
    }
  });

  it('also scores what a default workspace would choose', async () => {
    const report = await runEvaluation([caseOf()], { mode: 'CHOSEN', ks: [2], readManifest: async () => manifest });
    expect(report.mode).toBe('CHOSEN');
    expect(report.cases[0]!.error).toBeUndefined();
    expect(report.cases[0]!.metrics.predictions).toBeGreaterThan(0);
  });
});

const DB_PATH = join(process.cwd(), 'data', 'test-discovery-weak.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Weak labels from review history', () => {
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

  afterAll(async () => {
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('labels approved clips at the boundaries people kept and lists rejected ones as negatives', async () => {
    const workspace = await prisma.workspace.create({ data: { name: 'w', slug: `w-${Math.random()}`, planTier: 'PRO' } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: 'c', displayName: 'c', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/c' },
    });
    const video = await prisma.channelVideo.create({ data: {
      workspaceId: workspace.id, creatorId: creator.id, externalVideoId: 'v1', videoUrl: 'https://www.twitch.tv/videos/1', title: 'Stream', durationSec: 7200,
    } });
    await prisma.transcript.create({ data: { workspaceId: workspace.id, channelVideoId: video.id, objectKey: 'shared/recordings/twitch/v1/transcript.json', source: 'WHISPER', language: 'en' } });
    const clip = (startSec: number, currentVersion = 1) => prisma.clipJob.create({ data: {
      workspaceId: workspace.id, creatorId: creator.id, sourceUrl: 'https://www.twitch.tv/videos/1', title: 't', startSec, endSec: startSec + 30, durationSec: 30,
      transcript: 'x', layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '', compliancePassed: true, complianceScore: 90,
      complianceReportJson: '{}', sourceVideoId: video.id, currentVersion,
    } });
    const review = (clipId: string, action: string, at: Date) => prisma.reviewEvent.create({ data: { workspaceId: workspace.id, clipId, clipVersion: 1, action, createdAt: at } });
    const now = Date.now();
    const trimmed = await clip(100, 2);
    await prisma.clipVersion.create({ data: {
      workspaceId: workspace.id, clipId: trimmed.id, version: 2, editSpecJson: JSON.stringify({ startSec: 104, endSec: 126 }), durationSec: 22,
    } });
    await review(trimmed.id, 'APPROVE', new Date(now - 1000));
    const changedMind = await clip(500);
    await review(changedMind.id, 'APPROVE', new Date(now - 5000));
    await review(changedMind.id, 'REJECT', new Date(now - 1000));
    const kept = await clip(900);
    await review(kept.id, 'APPROVE', new Date(now - 1000));

    const cases = await weakLabelCases(prisma, { since: new Date(now - 86_400_000), workspaceId: workspace.id });
    expect(cases).toEqual([expect.objectContaining({
      id: `weak-${video.id}`, labelSource: 'WEAK', manifestKey: 'shared/recordings/twitch/v1/transcript.json', durationSec: 7200,
      labels: [{ startSec: 104, endSec: 126, labeller: 'review-history' }, { startSec: 900, endSec: 930, labeller: 'review-history' }],
      negatives: [{ startSec: 500, endSec: 530 }],
    })]);
    // The output is a valid cases file.
    expect(parseCases({ version: 1, cases })).toHaveLength(1);
  });
});
