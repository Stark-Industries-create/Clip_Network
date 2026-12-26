import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { DEFAULT_EDITING_STYLE_SPEC } from '@clip-network/shared';
import { readPeaks } from '../engines/editing/editor-assets.js';
import { alignTranscriptToSpeechWindows, buildTemplateAss, choosePunchIns, STICKER_CODES } from '@clip-network/clip-engine';
import { clipCaptionAss, placeStickers, spreadSentences } from '../engines/editing/render-clip.js';
import { claimEditorFrame, FRAME_EXPIRY_MS, FRAME_LEASE_MS, FRAME_STUCK_MS, requestEditorFrame } from '../engines/editing/editor-frames.js';

describe('Clip editor data and drafts', () => {
  const DB_PATH = join(process.cwd(), 'data', 'test-clip-editor.db');
  const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let workspaceId: string;
  let clipId: string;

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
      name: 'Editor Owner', email: 'owner@editor.test', password: 'Password123', workspaceName: 'Editor Studio', termsAccepted: true,
    } });
    owner = { authorization: `Bearer ${reg.json().data.token}` };
    workspaceId = reg.json().data.workspace.id;
    // Every style, not only the Free ones.
    await prisma.workspace.update({ where: { id: workspaceId }, data: { planTier: 'STARTER' } });
    const creator = await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: 'editme', displayName: 'Edit Me', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/editme',
    } });
    const clip = await prisma.clipJob.create({ data: {
      workspaceId, creatorId: creator.json().data.id, sourceUrl: 'https://www.twitch.tv/videos/1', title: 'A clip to edit',
      startSec: 100, endSec: 125, durationSec: 25, transcript: 'Hello there. This is the clip.', layout: 'CENTER_CROP_9_16',
      captionStyle: 'HIGH_ENERGY', executionStatus: 'COMPLETED', assScript: '',
      compliancePassed: true, complianceScore: 100, complianceReportJson: '{}',
    } });
    clipId = clip.id;
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('opens a clip with its current settings when there is no draft, and refuses other workspaces\' clips', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/clips/${clipId}/editor`, headers: owner });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({
      clip: { id: clipId, startSec: 100, endSec: 125, transcript: 'Hello there. This is the clip.' },
      spec: { baseVersion: 1, trim: { startSec: 100, endSec: 125 }, cuts: [], layout: 'CENTER_CROP_9_16' },
      draft: null, shots: [],
    });
    const other = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Other', email: 'other@editor.test', password: 'Password123', workspaceName: 'Other Studio', termsAccepted: true,
    } });
    const outsider = { authorization: `Bearer ${other.json().data.token}` };
    expect((await app.inject({ method: 'GET', url: `/api/v1/clips/${clipId}/editor`, headers: outsider })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PUT', url: `/api/v1/clips/${clipId}/draft`, headers: outsider,
      payload: { baseVersion: 1, spec: {} } })).statusCode).toBe(404);
  });

  it('saves, returns and resets a draft; refuses malformed or oversized ones', async () => {
    const bad = await app.inject({ method: 'PUT', url: `/api/v1/clips/${clipId}/draft`, headers: owner, payload: { baseVersion: 0, spec: [] } });
    expect(bad.statusCode).toBe(400);
    const huge = await app.inject({ method: 'PUT', url: `/api/v1/clips/${clipId}/draft`, headers: owner,
      payload: { baseVersion: 1, spec: { title: 'x'.repeat(210_000) } } });
    expect(huge.statusCode).toBe(400);

    const spec = { baseVersion: 1, trim: { startSec: 101, endSec: 124 }, cuts: [{ startSec: 105, endSec: 106 }], title: 'Shorter' };
    const saved = await app.inject({ method: 'PUT', url: `/api/v1/clips/${clipId}/draft`, headers: owner, payload: { baseVersion: 1, spec } });
    expect(saved.statusCode).toBe(200);
    const opened = await app.inject({ method: 'GET', url: `/api/v1/clips/${clipId}/editor`, headers: owner });
    expect(opened.json().data.spec).toEqual(spec);
    expect(opened.json().data.draft).toMatchObject({ baseVersion: 1, stale: false });

    const reset = await app.inject({ method: 'DELETE', url: `/api/v1/clips/${clipId}/draft`, headers: owner });
    expect(reset.json().data).toEqual({ reset: true });
    expect(await prisma.auditLog.count({ where: { workspaceId, action: 'CLIP_EDITS_RESET' } })).toBe(1);
    expect((await app.inject({ method: 'GET', url: `/api/v1/clips/${clipId}/editor`, headers: owner })).json().data.draft).toBeNull();
  });

  it('only people who may edit clips can save drafts', async () => {
    const viewer = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Viewer', email: 'viewer@editor.test', password: 'Password123', workspaceName: 'Viewer home', termsAccepted: true,
    } });
    await prisma.workspaceMember.create({ data: { workspaceId, userId: viewer.json().data.user.id, role: 'VIEWER' } });
    const headers = { authorization: `Bearer ${viewer.json().data.token}`, 'x-workspace-id': workspaceId };
    expect((await app.inject({ method: 'GET', url: `/api/v1/clips/${clipId}/editor`, headers })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: `/api/v1/clips/${clipId}/draft`, headers,
      payload: { baseVersion: 1, spec: {} } })).statusCode).toBe(403);
  });

  it('returns the captions file the export would burn in, in clip time', async () => {
    await prisma.clipJob.update({ where: { id: clipId }, data: { styleJson: JSON.stringify(DEFAULT_EDITING_STYLE_SPEC) } });
    const res = await app.inject({ method: 'GET', url: `/api/v1/clips/${clipId}/editor/captions`, headers: owner });
    expect(res.statusCode).toBe(200);
    const { ass, exact, notes } = res.json().data as { ass: string; exact: boolean; notes: string[] };
    expect(ass).toContain('PlayResY: 1920');
    expect(ass).toMatch(/^Dialogue: \d+,0:00:00\./m);
    expect(typeof exact).toBe('boolean');
    expect(Array.isArray(notes)).toBe(true);
    expect((await app.inject({ method: 'GET', url: `/api/v1/clips/${clipId}/editor/captions` })).statusCode).toBe(401);
  });

  it('gives the preview the same emoji stickers as the render, and serves their images', async () => {
    const emojiDir = join(process.cwd(), 'data', 'test-editor-emoji');
    mkdirSync(emojiDir, { recursive: true });
    for (const code of STICKER_CODES) writeFileSync(join(emojiDir, `${code}.png`), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const previous = process.env['CLIP_EMOJI_DIR'];
    process.env['CLIP_EMOJI_DIR'] = emojiDir;
    try {
      const look = {
        ...DEFAULT_EDITING_STYLE_SPEC, captions: { ...DEFAULT_EDITING_STYLE_SPEC.captions, enabled: true, emoji: true },
        templates: { hookTitle: true, lowerThird: true, endCard: 'Follow for more', progressBar: 'BOTTOM' as const },
      };
      await prisma.clipJob.update({ where: { id: clipId }, data: { styleJson: JSON.stringify(look), transcript: 'This one is on fire. Wait for it.' } });
      const res = await app.inject({ method: 'GET', url: `/api/v1/clips/${clipId}/editor/captions`, headers: owner });
      const { ass, stickers } = res.json().data as { ass: string; stickers: { code: string; atSec: number; x: number; y: number; sizePx: number }[] };
      const sentences = spreadSentences('This one is on fire. Wait for it.', 25);
      expect(stickers).toEqual(placeStickers(sentences, 25, look.captions.position));
      expect(stickers[0]).toMatchObject({ code: '1f525', x: 455, sizePx: 170 });
      // Drawn as a sticker, so the caption text leaves the emoji out, as in the render.
      const row = await prisma.clipJob.findUniqueOrThrow({ where: { id: clipId }, include: { creator: { select: { requiredTopicsJson: true } } } });
      const keywords = JSON.parse(row.creator.requiredTopicsJson) as string[];
      const plain = alignTranscriptToSpeechWindows(row.transcript, [{ startSec: 0, endSec: 25 }]);
      expect(ass).toBe(clipCaptionAss(plain, { look, captionStyle: 'HIGH_ENERGY', keywords, stickers: true, split: false, letterboxed: false, speakerShots: [] }));
      expect(ass).not.toBe(clipCaptionAss(plain, { look, captionStyle: 'HIGH_ENERGY', keywords, stickers: false, split: false, letterboxed: false, speakerShots: [] }));
      // Template graphics, the progress bar and the zooms come from the render's own functions and inputs.
      const extras = res.json().data as { overlayAss: string; progressBar: unknown; punchIns: unknown; zoom: number };
      expect(extras.overlayAss).toBe(buildTemplateAss(look.templates, { title: row.title, creatorName: 'Edit Me', durationSec: 25 }));
      expect(extras.overlayAss).toContain('Follow for more');
      expect(extras.progressBar).toEqual({ position: 'BOTTOM', color: look.captions.highlightColor, durationSec: 25 });
      expect(extras.punchIns).toEqual(choosePunchIns(sentences, 25, look.motion, keywords));
      expect(extras.zoom).toBe(look.motion.punchInZoomPct / 100);
      const image = await app.inject({ method: 'GET', url: '/api/v1/editor/stickers/1f525.png' });
      expect(image.statusCode).toBe(200);
      expect(image.headers['content-type']).toBe('image/png');
      expect((await app.inject({ method: 'GET', url: '/api/v1/editor/stickers/..%2Fsecret.png' })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: '/api/v1/editor/stickers/1f600.png' })).statusCode).toBe(404);
    } finally {
      if (previous === undefined) delete process.env['CLIP_EMOJI_DIR']; else process.env['CLIP_EMOJI_DIR'] = previous;
      rmSync(emojiDir, { recursive: true, force: true });
      await prisma.clipJob.update({ where: { id: clipId }, data: { styleJson: null, transcript: 'Hello there. This is the clip.' } });
    }
  });

  it('previews unsaved cuts and edited captions on the export timeline, and exports them as a version', async () => {
    const look = { ...DEFAULT_EDITING_STYLE_SPEC, templates: { hookTitle: false, lowerThird: false, endCard: null, progressBar: 'BOTTOM' as const } };
    await prisma.clipJob.update({ where: { id: clipId }, data: { styleJson: JSON.stringify(look), outputMp4Path: 'clips/edit.mp4' } });
    try {
      const captions = [
        { startSec: 0.5, endSec: 2, text: 'keep this part', words: [
          { startSec: 0.5, endSec: 1, text: 'keep' }, { startSec: 1, endSec: 1.5, text: 'this' }, { startSec: 1.5, endSec: 2, text: 'part' }] },
        { startSec: 5, endSec: 7, text: 'cut this sentence', words: [
          { startSec: 5, endSec: 5.5, text: 'cut' }, { startSec: 5.5, endSec: 6.2, text: 'this' }, { startSec: 6.2, endSec: 7, text: 'sentence' }] },
        { startSec: 9, endSec: 10, text: 'and end', words: [{ startSec: 9, endSec: 9.5, text: 'and' }, { startSec: 9.5, endSec: 10, text: 'end' }] },
      ];
      const preview = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/editor/preview`, headers: owner,
        payload: { cuts: [{ startSec: 4, endSec: 8 }], captions } });
      expect(preview.statusCode).toBe(200);
      const data = preview.json().data as { ass: string; keptParts: unknown; progressBar: { durationSec: number } };
      expect(data.keptParts).toEqual([{ startSec: 0, endSec: 4 }, { startSec: 8, endSec: 25 }]);
      // The cut sentence is gone, and the last line moved 4 s earlier with its words.
      expect(data.ass).not.toMatch(/SENTENCE/i);
      expect(data.ass).toMatch(/Dialogue: \d+,0:00:05\.00/);
      expect(data.progressBar.durationSec).toBeCloseTo(21, 1);
      expect((await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/editor/preview`, headers: owner,
        payload: { cuts: 'all' } })).statusCode).toBe(400);

      // Exported as a version: the cuts and captions are kept with it.
      const version = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/versions`, headers: owner,
        payload: { baseVersion: 1, edits: { cuts: [{ startSec: 4, endSec: 8 }], captions: [captions[0], captions[2]] } } });
      expect(version.json()).toMatchObject({ success: true });
      const row = await prisma.clipVersion.findFirstOrThrow({ where: { clipId, version: 2 } });
      expect(JSON.parse(row.editSpecJson).cuts).toEqual([{ startSec: 4, endSec: 8 }]);
      expect(JSON.parse(row.captionsJson!)[0].words).toHaveLength(3);
      const tooMuch = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/versions`, headers: owner,
        payload: { baseVersion: 1, edits: { cuts: [{ startSec: 0, endSec: 24.5 }] } } });
      expect(tooMuch.statusCode).toBeGreaterThanOrEqual(400);
      await prisma.clipVersion.deleteMany({ where: { clipId, version: { gt: 1 } } });
    } finally {
      await prisma.clipJob.update({ where: { id: clipId }, data: { styleJson: null, outputMp4Path: null } });
    }
  });

  it('lists the recording around the clip and previews a new length', async () => {
    // Without file storage there is no editor video, so nothing beyond the clip itself is offered.
    const source = await app.inject({ method: 'GET', url: `/api/v1/clips/${clipId}/editor/source`, headers: owner });
    expect(source.json().data).toMatchObject({ lines: [], earliestSec: 100, latestSec: 125, previewFrom: 100, previewTo: 125, minSec: 3, maxSec: 180 });
    const longer = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/editor/preview`, headers: owner,
      payload: { trim: { startSec: 95, endSec: 125 }, cuts: [{ startSec: 1, endSec: 2 }] } });
    expect(longer.statusCode).toBe(200);
    expect(longer.json().data.keptParts).toEqual([{ startSec: 0, endSec: 1 }, { startSec: 2, endSec: 30 }]);
    const tooLong = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/editor/preview`, headers: owner,
      payload: { trim: { startSec: 0, endSec: 400 } } });
    expect(tooLong.statusCode).toBe(400);
  });

  it('previews a look being tried and exports it as the style of the version', async () => {
    const look = { ...DEFAULT_EDITING_STYLE_SPEC, captions: { ...DEFAULT_EDITING_STYLE_SPEC.captions, position: 'TOP' as const },
      templates: { hookTitle: true, lowerThird: false, endCard: 'See you', progressBar: 'TOP' as const } };
    const preview = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/editor/preview`, headers: owner,
      payload: { style: { id: 'builtin:high-energy', spec: look } } });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().data.overlayAss).toContain('See you');
    expect(preview.json().data.progressBar).toMatchObject({ position: 'TOP' });
    const plain = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/editor/preview`, headers: owner,
      payload: { style: { id: 'plain', spec: null } } });
    expect(plain.json().data).toMatchObject({ overlayAss: null, progressBar: null, colour: null });
    expect((await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/editor/colour.png`, headers: owner,
      payload: { color: { profile: 'NOPE', intensity: 5 } } })).statusCode).toBe(400);

    await prisma.clipJob.update({ where: { id: clipId }, data: { outputMp4Path: 'clips/edit.mp4' } });
    try {
      const version = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/versions`, headers: owner,
        payload: { baseVersion: 1, edits: { style: look, editingStyleId: 'builtin:comedy' } } });
      expect(version.json()).toMatchObject({ success: true });
      const row = await prisma.clipVersion.findFirstOrThrow({ where: { clipId, version: 2 } });
      // The tuned look is copied into the version, kept under the style it started from.
      expect(JSON.parse(row.editSpecJson)).toMatchObject({ editingStyleId: 'builtin:comedy', style: look });
      await prisma.clipVersion.deleteMany({ where: { clipId, version: { gt: 1 } } });
    } finally {
      await prisma.clipJob.update({ where: { id: clipId }, data: { outputMp4Path: null } });
    }
  });

  it('previews and exports text boxes, manual framing and a layout', async () => {
    const texts = [{ id: 't1', text: 'Big news', startSec: 2, endSec: 5, x: 540, y: 400, preset: 'CARD', sizePx: 72 }];
    const reframe = { points: [{ t: 0, centerX: 0.3 }, { t: 10, centerX: 0.7 }] };
    const preview = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/editor/preview`, headers: owner,
      payload: { texts, reframe, layout: 'CENTER_CROP_9_16' } });
    expect(preview.statusCode).toBe(200);
    const overlayLine = (preview.json().data.overlayAss as string).split('\n').find((line) => line.includes('Big news'));
    expect(overlayLine).toContain('Dialogue: 3,0:00:02.00,0:00:05.00,TextCard,');
    expect(overlayLine).toContain('pos(540,400)');
    expect((await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/editor/preview`, headers: owner,
      payload: { reframe: { points: [{ t: 1, centerX: 2 }] } } })).statusCode).toBe(400);
    await prisma.clipJob.update({ where: { id: clipId }, data: { outputMp4Path: 'clips/edit.mp4' } });
    try {
      const version = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/versions`, headers: owner,
        payload: { baseVersion: 1, edits: { texts, reframe, layout: 'CENTER_CROP_9_16' } } });
      expect(version.json()).toMatchObject({ success: true });
      const row = await prisma.clipVersion.findFirstOrThrow({ where: { clipId, version: 2 } });
      expect(JSON.parse(row.editSpecJson)).toMatchObject({ texts, reframe, layout: 'CENTER_CROP_9_16' });
      await prisma.clipVersion.deleteMany({ where: { clipId, version: { gt: 1 } } });
    } finally {
      await prisma.clipJob.update({ where: { id: clipId }, data: { outputMp4Path: null } });
    }
  });

  it('queues exact frames once, hands each to one worker, drops stale ones and refuses bad requests', async () => {
    const noTime = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/editor/frame`, headers: owner, payload: { t: 'abc' } });
    expect(noTime.statusCode).toBe(400);
    // Tests run without file storage, which frames need.
    expect((await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/editor/frame`, headers: owner, payload: { t: 1 } })).statusCode).toBe(503);
    expect((await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/editor/frame`, headers: owner,
      payload: { t: 1, draft: { cuts: [{ startSec: 2, endSec: 1 }] } } })).statusCode).toBe(400);

    const clip = await prisma.clipJob.findUniqueOrThrow({ where: { id: clipId } });
    const first = await requestEditorFrame(prisma, clip, 1.21);
    const again = await requestEditorFrame(prisma, clip, 1.2);
    expect(again.id).toBe(first.id);
    expect(first).toMatchObject({ status: 'QUEUED', atSec: 36 / 30 });
    // The same moment with unsaved edits is a different frame.
    const edited = await requestEditorFrame(prisma, clip, 1.2, { cuts: [{ startSec: 3, endSec: 4 }] });
    expect(edited.id).not.toBe(first.id);
    expect(JSON.parse(edited.draftJson!)).toEqual({ cuts: [{ startSec: 3, endSec: 4 }] });
    await prisma.editorFrame.delete({ where: { id: edited.id } });
    const claimed = await claimEditorFrame(prisma);
    expect(claimed).toMatchObject({ id: first.id, status: 'RUNNING', attempts: 1 });
    expect(await claimEditorFrame(prisma)).toBeNull();

    // A frame nobody picked up in time is not made; asking for it again queues it afresh.
    const late = await requestEditorFrame(prisma, clip, 5);
    await prisma.editorFrame.update({ where: { id: late.id }, data: { createdAt: new Date(Date.now() - FRAME_EXPIRY_MS - 1000) } });
    expect(await claimEditorFrame(prisma)).toBeNull();
    expect((await prisma.editorFrame.findUniqueOrThrow({ where: { id: late.id } })).status).toBe('FAILED');
    await prisma.editorFrame.update({ where: { id: late.id }, data: { updatedAt: new Date(Date.now() - FRAME_EXPIRY_MS - 1000) } });
    expect((await requestEditorFrame(prisma, clip, 5)).status).toBe('QUEUED');
  });

  it('stops trying a frame that keeps failing, tells the editor so, and starts over once the failure is old', async () => {
    await prisma.editorFrame.deleteMany({ where: { clipId } });
    const clip = await prisma.clipJob.findUniqueOrThrow({ where: { id: clipId } });
    // The route only needs storage to be set up; a failed frame is answered without reading from it.
    const storageEnv = ['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const;
    const before = storageEnv.map((name) => process.env[name]);
    Object.assign(process.env, { S3_ENDPOINT: 'http://storage.test', S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' });
    const poll = () => app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/editor/frame`, headers: owner, payload: { t: 8 } });
    // What the worker does when ffmpeg fails on a frame.
    const workerFails = async () => {
      const claimed = await claimEditorFrame(prisma);
      expect(claimed).not.toBeNull();
      await prisma.editorFrame.update({ where: { id: claimed!.id }, data: { status: 'FAILED', errorMessage: 'The frame could not be made.' } });
      return claimed!;
    };
    try {
      expect((await poll()).statusCode).toBe(202);
      expect((await workerFails()).attempts).toBe(1);
      // One try left: the next poll queues it again and keeps the count.
      expect((await poll()).statusCode).toBe(202);
      const row = await prisma.editorFrame.findFirstOrThrow({ where: { clipId } });
      expect(row).toMatchObject({ status: 'QUEUED', attempts: 1 });
      expect((await workerFails()).attempts).toBe(2);
      // Out of tries: every poll now gets the final answer and the worker is not handed the frame again.
      for (let i = 0; i < 3; i += 1) {
        const res = await poll();
        expect(res.statusCode).toBe(422);
        expect(res.json()).toMatchObject({ success: false, error: 'The frame could not be made.' });
      }
      expect(await claimEditorFrame(prisma)).toBeNull();
      expect(await prisma.editorFrame.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'FAILED', attempts: 2 });

      // Once the failure is older than the expiry, asking again starts over with a full set of tries.
      await prisma.editorFrame.update({ where: { id: row.id }, data: { updatedAt: new Date(Date.now() - FRAME_EXPIRY_MS - 1000) } });
      expect(await requestEditorFrame(prisma, clip, 8)).toMatchObject({ id: row.id, status: 'QUEUED', attempts: 0, errorMessage: null });

      // A last try cut short by a stopped worker does not stay RUNNING for good: it reads as failed.
      await prisma.editorFrame.update({ where: { id: row.id }, data: { status: 'RUNNING', attempts: 2 } });
      expect(await requestEditorFrame(prisma, clip, 8)).toMatchObject({ id: row.id, status: 'RUNNING' });
      // Past the lease a live worker may still be rendering it, so it is left alone.
      await prisma.editorFrame.update({ where: { id: row.id }, data: { updatedAt: new Date(Date.now() - FRAME_LEASE_MS - 1000) } });
      expect(await requestEditorFrame(prisma, clip, 8)).toMatchObject({ id: row.id, status: 'RUNNING' });
      await prisma.editorFrame.update({ where: { id: row.id }, data: { updatedAt: new Date(Date.now() - FRAME_STUCK_MS - 1000) } });
      expect(await requestEditorFrame(prisma, clip, 8)).toMatchObject({ id: row.id, status: 'FAILED', errorMessage: 'The frame could not be made.' });
    } finally {
      storageEnv.forEach((name, index) => {
        if (before[index] === undefined) delete process.env[name];
        else process.env[name] = before[index];
      });
      await prisma.editorFrame.deleteMany({ where: { clipId } });
    }
  });

  it('fixes the flagged edit checks in a new version, and says what it leaves to a person', async () => {
    const style = structuredClone(DEFAULT_EDITING_STYLE_SPEC);
    style.motion.zoomRhythm = 'OFF';
    await prisma.clipJob.update({ where: { id: clipId }, data: {
      outputMp4Path: 'clips/fix.mp4', styleJson: JSON.stringify(style),
      editReviewJson: JSON.stringify([
        { id: 'HOOK', ok: false, detail: '', value: 2.15, atSec: 0 },
        { id: 'FRAMING', ok: false, detail: '', value: 25 },
        { id: 'VISUAL_CHANGE', ok: false, detail: '', value: 25, atSec: 0 },
      ]),
    } });
    try {
      const detail = (await app.inject({ method: 'GET', url: `/api/v1/clips/${clipId}`, headers: owner })).json().data;
      expect(detail.checkFixes.fixes.map((fix: { id: string }) => fix.id)).toEqual(['HOOK', 'VISUAL_CHANGE']);
      expect(detail.checkFixes.skipped).toEqual([{ id: 'FRAMING', reason: expect.any(String) }]);
      const fixed = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/fix-checks`, headers: owner, payload: { baseVersion: 1 } });
      expect(fixed.statusCode).toBe(202);
      const row = await prisma.clipVersion.findFirstOrThrow({ where: { clipId, version: 2 } });
      const spec = JSON.parse(row.editSpecJson);
      expect(spec.cuts).toEqual([{ startSec: 0, endSec: 2 }]);
      expect(spec.style.motion.zoomRhythm).toBe('STEADY');
      const event = await prisma.reviewEvent.findFirstOrThrow({ where: { clipId, clipVersion: 2 }, orderBy: { createdAt: 'desc' } });
      expect(event.notes).toMatch(/^Fixed from the edit check: Start 2\.0 s later/);
      // A second click while that version is being made is refused, like any edit.
      expect((await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/fix-checks`, headers: owner, payload: { baseVersion: 1 } })).statusCode).toBe(409);
    } finally {
      await prisma.clipVersion.deleteMany({ where: { clipId, version: { gt: 1 } } });
      await prisma.clipJob.update({ where: { id: clipId }, data: { currentVersion: 1, styleJson: null, outputMp4Path: null, editReviewJson: null } });
    }
  });

  it('turns FFmpeg peak levels into 0-1 waveform bars', () => {
    const log = ['lavfi.astats.Overall.Peak_level=-inf', 'lavfi.astats.Overall.Peak_level=-30.000000', 'lavfi.astats.Overall.Peak_level=0.000000'].join('\n');
    expect(readPeaks(log)).toEqual([0, 0.5, 1]);
  });
});
