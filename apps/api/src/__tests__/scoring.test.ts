import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import type { TimedSpeechCue } from '@clip-network/clip-engine';
import { AUTO_CLIP_LENGTHS, clipLengthsFor, DEFAULT_SCORE_WEIGHTS, durationFitScore, weightedScore } from '@clip-network/shared';
import { buildServer } from '../server.js';
import { chooseForWorkspace, scoreHighlight, selectHighlights, type SelectedHighlight } from '../engines/editing/source-automation.js';
import { parseLlmPicks } from '../integrations/llm-highlights.js';

/** A ten-minute talk of distinct four-second sentences, so any window length is possible. */
function talk(durationSec = 600): { durationSec: number; cues: TimedSpeechCue[] } {
  const cues: TimedSpeechCue[] = [];
  for (let i = 0, t = 1; t + 4 < durationSec - 1; i++, t += 4.3) {
    cues.push({ startSec: t, endSec: t + 4, text: `Rocket${i} engineers${i} tested${i} the${i} booster${i} again${i}.` });
  }
  return { durationSec, cues };
}
const always = () => 50;
const passAll = () => ({ passed: true, score: 80, matchedTopics: [] as string[] });

describe('Clip length presets', () => {
  it('keeps the original numbers for Automatic and scales presets around their length', () => {
    expect(clipLengthsFor(null)).toEqual(AUTO_CLIP_LENGTHS);
    expect(clipLengthsFor({ durationPreset: 'AUTO' })).toEqual(AUTO_CLIP_LENGTHS);
    expect(clipLengthsFor({ durationPreset: '60' })).toMatchObject({ minSec: 42, targetSec: 60, maxSec: 78, pickMaxSec: 78, padMaxSec: 79 });
    expect(clipLengthsFor({ durationPreset: 'CUSTOM', customMinSec: 20, customMaxSec: 40 })).toMatchObject({ minSec: 20, targetSec: 30, maxSec: 40 });
    // A custom preset without its range falls back to Automatic rather than guessing.
    expect(clipLengthsFor({ durationPreset: 'CUSTOM' })).toEqual(AUTO_CLIP_LENGTHS);
    expect(durationFitScore(60, clipLengthsFor({ durationPreset: '60' }))).toBe(100);
    expect(durationFitScore(78, clipLengthsFor({ durationPreset: '60' }))).toBe(0);
  });

  it('cuts longer clips for a longer preset from the same transcript', () => {
    const manifest = talk();
    const auto = selectHighlights(manifest, always);
    const long = selectHighlights(manifest, always, undefined, clipLengthsFor({ durationPreset: '90' }));
    expect(auto.length).toBeGreaterThan(0);
    expect(long.length).toBeGreaterThan(0);
    for (const clip of auto) expect(clip.endSec - clip.startSec).toBeLessThanOrEqual(AUTO_CLIP_LENGTHS.padMaxSec);
    for (const clip of long) {
      expect(clip.endSec - clip.startSec).toBeGreaterThanOrEqual(63);
      expect(clip.endSec - clip.startSec).toBeLessThanOrEqual(118);
    }
  });
});

describe('Choosing from shared candidates', () => {
  const moment = (startSec: number, length: number, scores: NonNullable<SelectedHighlight['scores']>, rank: number): SelectedHighlight => ({
    startSec, endSec: startSec + length, transcript: `moment at ${startSec}`, cues: [], rank, contentType: 'CONVERSATION', scores,
  });

  it('ranks by the workspace weights when it set its own, and by hook score otherwise', () => {
    const manifest = { ...talk(), highlights: [
      moment(100, 25, { hook: 90, information: 10 }, 90),
      // Overlapping, so only one of the two can be chosen.
      moment(110, 25, { hook: 20, information: 95 }, 20),
    ] };
    expect(chooseForWorkspace(manifest, passAll)[0]!.startSec).toBe(100);
    const informative = { ...DEFAULT_SCORE_WEIGHTS, hook: 0, information: 5, duration: 0 };
    expect(chooseForWorkspace(manifest, passAll, { lengths: AUTO_CLIP_LENGTHS, weights: informative })[0]!.startSec).toBe(110);
  });

  it('keeps a quick first pass to its refined moments instead of filling up with rule picks', () => {
    // 30 minutes: a budget of three clips, and one refined moment.
    const manifest = { ...talk(1800), highlights: [moment(100, 25, { hook: 90 }, 90)] };
    expect(chooseForWorkspace(manifest, passAll).length).toBeGreaterThan(1);
    expect(chooseForWorkspace(manifest, passAll, undefined, 0, true).map((m) => m.startSec)).toEqual([100]);
  });

  it('skips shared candidates of the wrong length and makes its own instead', () => {
    const manifest = { ...talk(), highlights: [moment(100, 25, { hook: 90 }, 90)] };
    const lengths = clipLengthsFor({ durationPreset: '90' });
    const chosen = chooseForWorkspace(manifest, passAll, { lengths, weights: null });
    expect(chosen.length).toBeGreaterThanOrEqual(1);
    expect(chosen.some((m) => m.startSec === 100 && m.endSec === 125)).toBe(false);
    for (const m of chosen) expect(m.endSec - m.startSec).toBeGreaterThanOrEqual(63);
  });

  it('scores topic, campaign and length on top of the model scores', () => {
    const highlight = { ...moment(0, 22, { hook: 80 }, 80), transcript: 'The Acme Rocket launched today from the coast' };
    const { scores, total } = scoreHighlight(highlight, { matchedTopics: ['rocket'] }, 2,
      { lengths: AUTO_CLIP_LENGTHS, weights: null, campaignTerms: ['acme rocket', 'space'] });
    expect(scores).toEqual({ hook: 80, duration: 100, topic: 50, campaign: 100 });
    expect(total).toBe(weightedScore(scores, DEFAULT_SCORE_WEIGHTS));
    const miss = scoreHighlight(highlight, { matchedTopics: [] }, 0, { lengths: AUTO_CLIP_LENGTHS, weights: null, campaignTerms: ['acme rock'] });
    expect(miss.scores.campaign).toBe(0);
  });

  it('reads quality scores and a known category from the model answer', () => {
    const picks = parseLlmPicks(JSON.stringify({ highlights: [
      { first_line: 2, last_line: 5, hook_score: 70, scores: { emotion: 140, information: 'x', context: 55 }, category: 'hot take', reason: 'spicy' },
      { first_line: 6, last_line: 8, hook_score: 60, category: 'NONSENSE' },
    ] }), 0, 10, 5);
    expect(picks[0]).toMatchObject({ hookScore: 70, scores: { emotion: 100, context: 55 }, category: 'HOT_TAKE', reason: 'spicy' });
    expect(picks[1]).not.toHaveProperty('category');
    expect(picks[1]).not.toHaveProperty('scores');
  });
});

describe('Scoring profile API', () => {
  const DB_PATH = join(process.cwd(), 'data', 'test-scoring.db');
  const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let workspaceId: string;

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
    app = buildServer(prisma);
    await app.ready();
    const reg = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Score Owner', email: 'owner@scoring.test', password: 'Password123', workspaceName: 'Scoring Studio', termsAccepted: true,
    } });
    owner = { authorization: `Bearer ${reg.json().data.token}` };
    workspaceId = reg.json().data.workspace.id;
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('starts on Automatic with default weights, and only admins change it', async () => {
    const start = await app.inject({ method: 'GET', url: '/api/v1/workspace/scoring-profile', headers: owner });
    expect(start.json().data).toMatchObject({ durationPreset: 'AUTO', weightsCustomized: false, weights: DEFAULT_SCORE_WEIGHTS, lengths: AUTO_CLIP_LENGTHS });

    const bad = await app.inject({ method: 'PUT', url: '/api/v1/workspace/scoring-profile', headers: owner,
      payload: { durationPreset: 'CUSTOM', customMinSec: 30, customMaxSec: 32 } });
    expect(bad.statusCode).toBe(400);
    const zero = await app.inject({ method: 'PUT', url: '/api/v1/workspace/scoring-profile', headers: owner,
      payload: { durationPreset: 'AUTO', weights: Object.fromEntries(Object.keys(DEFAULT_SCORE_WEIGHTS).map((k) => [k, 0])) } });
    expect(zero.statusCode).toBe(400);

    const weights = { ...DEFAULT_SCORE_WEIGHTS, information: 5, hook: 1 };
    const saved = await app.inject({ method: 'PUT', url: '/api/v1/workspace/scoring-profile', headers: owner,
      payload: { durationPreset: '90', weights } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data).toMatchObject({ durationPreset: '90', weightsCustomized: true, weights, lengths: { targetSec: 90 } });
    expect(await prisma.auditLog.count({ where: { workspaceId, action: 'SCORING_PROFILE_UPDATED' } })).toBe(1);

    const reset = await app.inject({ method: 'PUT', url: '/api/v1/workspace/scoring-profile', headers: owner,
      payload: { durationPreset: 'CUSTOM', customMinSec: 20, customMaxSec: 45, weights: null } });
    expect(reset.json().data).toMatchObject({ durationPreset: 'CUSTOM', customMinSec: 20, customMaxSec: 45, weightsCustomized: false });

    const member = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Member', email: 'member@scoring.test', password: 'Password123', workspaceName: 'Member home', termsAccepted: true,
    } });
    await prisma.workspaceMember.create({ data: { workspaceId, userId: member.json().data.user.id, role: 'MEMBER' } });
    const headers = { authorization: `Bearer ${member.json().data.token}`, 'x-workspace-id': workspaceId };
    expect((await app.inject({ method: 'GET', url: '/api/v1/workspace/scoring-profile', headers })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: '/api/v1/workspace/scoring-profile', headers, payload: { durationPreset: '15' } })).statusCode).toBe(403);
  });
});
