import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import {
  classifyHook, creativeSignalsFor, parseCreativeSignals, signalsForVersion, topKeywords, type CreativeSignals,
  ruleCategory, ruleReactionScore, ruleReason,
} from '@clip-network/shared';
import { prismaClientFor } from '../db.js';
import { createClipVersion } from '../engines/editing/clip-versions.js';

describe('Creative signals', () => {
  it('names the kind of opening a clip has', () => {
    expect(classifyHook('Why does nobody talk about this?')).toBe('QUESTION');
    expect(classifyHook('3 things I wish I knew before streaming')).toBe('NUMBER');
    expect(classifyHook("You're doing it wrong and here is why")).toBe('CONFLICT');
    expect(classifyHook('Turns out the patch fixed nothing')).toBe('REVEAL');
    expect(classifyHook('So I was walking home last night')).toBe('STORY_OPEN');
    expect(classifyHook('This is the best build in the game')).toBe('BOLD_CLAIM');
    expect(classifyHook('and then we moved on to the next round')).toBe('NONE');
    expect(classifyHook('')).toBe('NONE');
  });

  it('picks repeated content words as topics, ignoring filler', () => {
    expect(topKeywords('The dragon build is strong. Really strong dragon build, really. Dragon dragon.'))
      .toEqual(['dragon', 'build', 'strong']);
    // Said once, or shorter than five letters: not a topic.
    expect(topKeywords('Raid night with the guild')).toEqual([]);
  });

  it('describes a clip from its cues, audio peaks and layout', () => {
    const signals = creativeSignalsFor({
      cues: [{ startSec: 0, endSec: 2, text: 'Why did the boss reset?' }, { startSec: 6, endSec: 9, text: 'Because of the timer.' }],
      transcript: 'Why did the boss reset? Because of the timer. The timer resets the boss every time.',
      durationSec: 20, category: 'INSIGHT', contentType: 'COMMENTARY', layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL',
      matchedTopics: ['Raids'], peaks: [14, 3, 25], modelRanked: true,
    });
    expect(signals).toEqual({
      v: 1, hookType: 'QUESTION', category: 'INSIGHT', contentType: 'COMMENTARY', topics: ['raids', 'timer'],
      layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', durationSec: 20, pacingWps: 0.8,
      // The peak at 25 s is past the end of the clip.
      loudPeaks: 2, firstPeakSec: 3, signalSources: ['transcript', 'audio', 'model'],
    });
    expect(parseCreativeSignals(JSON.stringify(signals))).toEqual(signals);
    expect(parseCreativeSignals('{"v":1}')).toBeNull();
    expect(parseCreativeSignals('not json')).toBeNull();
    expect(creativeSignalsFor({ ...signals, cues: [], transcript: '', peaks: undefined, modelRanked: false }))
      .toMatchObject({ hookType: 'NONE', pacingWps: 0, loudPeaks: 0, signalSources: ['transcript'] });
  });

  it('keeps the candidate signals for a version but takes its layout, length and shape', () => {
    const base = creativeSignalsFor({ cues: [], transcript: 'x', durationSec: 30, category: 'FUNNY', layout: 'CENTER_CROP_9_16', captionStyle: 'A' });
    expect(signalsForVersion(base, { layout: 'PIP_FACECAM', captionStyle: 'B', durationSec: 24.123, format: 'SQUARE_1_1', edited: true }))
      .toEqual({ ...base, layout: 'PIP_FACECAM', captionStyle: 'B', durationSec: 24.12, format: 'SQUARE_1_1', edited: true });
    const edited: CreativeSignals = { ...base, format: 'SQUARE_1_1', edited: true };
    expect(signalsForVersion(edited, { layout: 'L', captionStyle: 'C', durationSec: 30, format: 'VERTICAL_9_16', edited: false }))
      .toEqual({ ...base, layout: 'L', captionStyle: 'C' });
  });
});

const DB_PATH = join(process.cwd(), 'data', 'test-creative-signals.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Creative signals on clip versions', () => {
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

  async function clipWithHighlight(signals: CreativeSignals | null) {
    const workspace = await prisma.workspace.create({ data: { name: 'w', slug: `w-${Math.random()}`, planTier: 'PRO' } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: 'c', displayName: 'c', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/c' },
    });
    const clip = await prisma.clipJob.create({ data: {
      workspaceId: workspace.id, creatorId: creator.id, sourceUrl: 'https://www.twitch.tv/videos/1', title: 't', startSec: 100, endSec: 130,
      durationSec: 30, transcript: 'x', layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '', compliancePassed: true,
      complianceScore: 90, complianceReportJson: '{}', executionStatus: 'COMPLETED', sourceOffsetSec: 90,
    } });
    if (signals) {
      const video = await prisma.channelVideo.create({ data: {
        workspaceId: workspace.id, creatorId: creator.id, externalVideoId: `v${Math.random()}`, videoUrl: 'https://www.twitch.tv/videos/1', title: 'v',
      } });
      await prisma.highlight.create({ data: {
        workspaceId: workspace.id, channelVideoId: video.id, clipId: clip.id, startSec: 100, endSec: 130, creativeSignalsJson: JSON.stringify(signals),
      } });
    }
    return clip;
  }

  it('stores the original and the edited version with the signals each was posted with', async () => {
    const base = creativeSignalsFor({ cues: [], transcript: 'Why not?', durationSec: 30, category: 'FUNNY', layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL' });
    const clip = await clipWithHighlight(base);
    await createClipVersion(prisma, { clip, baseVersion: clip.currentVersion, kind: 'EDIT', edits: { layout: 'PIP_FACECAM', trim: { startSec: 100, endSec: 120 } } });
    const versions = await prisma.clipVersion.findMany({ where: { clipId: clip.id }, orderBy: { version: 'asc' } });
    expect(versions.map((v) => parseCreativeSignals(v.creativeSignalsJson))).toEqual([
      base,
      { ...base, layout: 'PIP_FACECAM', durationSec: 20, edited: true },
    ]);
  });

  it('leaves version signals empty for a clip without a stored highlight', async () => {
    const clip = await clipWithHighlight(null);
    await createClipVersion(prisma, { clip, baseVersion: clip.currentVersion, kind: 'EDIT', edits: { title: 'New title' } });
    const versions = await prisma.clipVersion.findMany({ where: { clipId: clip.id } });
    expect(versions).toHaveLength(2);
    expect(versions.every((v) => v.creativeSignalsJson === null)).toBe(true);
  });
});

describe('rule-picked moments', () => {
  const base = { hookType: 'NONE' as const, loudPeaks: 0, pacingWps: 2 };

  it('names a category from what was measured', () => {
    expect(ruleCategory(base, 'and then haha no way')).toBe('FUNNY');
    expect(ruleCategory({ ...base, loudPeaks: 2 }, 'what')).toBe('REACTION');
    expect(ruleCategory({ ...base, hookType: 'STORY_OPEN' }, 'so one day')).toBe('STORY');
    expect(ruleCategory({ ...base, hookType: 'BOLD_CLAIM' }, 'best ever')).toBe('HOT_TAKE');
    expect(ruleCategory({ ...base, hookType: 'REVEAL' }, 'turns out')).toBe('INSIGHT');
    expect(ruleCategory(base, 'plain talk')).toBe('OTHER');
  });

  it('writes a plain reason from the signals', () => {
    expect(ruleReason({ ...base, hookType: 'QUESTION', loudPeaks: 1, firstPeakSec: 4.4 }))
      .toBe('Opens with a question, a loud reaction 4 seconds in.');
    expect(ruleReason({ ...base, loudPeaks: 3, firstPeakSec: 0.2 }, ['fortnite']))
      .toBe('3 loud reactions, the first right at the start, mentions fortnite.');
    expect(ruleReason({ ...base, pacingWps: 3.4 })).toBe('Fast, steady talk all the way through.');
    expect(ruleReason(base)).toBe('A complete stretch of clear speech, picked by its words alone.');
  });

  it('grades reactions only when the audio was measured', () => {
    expect(ruleReactionScore(undefined)).toBeUndefined();
    expect(ruleReactionScore(0)).toBe(35);
    expect(ruleReactionScore(2)).toBe(75);
    expect(ruleReactionScore(9)).toBe(95);
    // Measured against its own recording: the same three peaks are ordinary in a loud stream, a lot in a quiet talk.
    expect(ruleReactionScore(3, 3)).toBe(65);
    expect(ruleReactionScore(3, 0.1)).toBe(93);
    expect(ruleReactionScore(0, 3)).toBe(35);
  });
});
