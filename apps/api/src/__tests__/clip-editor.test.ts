import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildServer } from '../server.js';
import { DEFAULT_EDITING_STYLE_SPEC } from '@clip-network/shared';
import { readPeaks } from '../engines/editing/editor-assets.js';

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
    const sql = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema-datamodel', schema, '--script'],
      { encoding: 'utf8', env: { ...process.env, DATABASE_URL: DB_URL } });
    mkdirSync(dirname(DB_PATH), { recursive: true });
    const database = new DatabaseSync(DB_PATH);
    try { database.exec(sql); } finally { database.close(); }
    prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
    await prisma.$connect();
    app = buildServer(prisma);
    await app.ready();
    const reg = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Editor Owner', email: 'owner@editor.test', password: 'Password123', workspaceName: 'Editor Studio', termsAccepted: true,
    } });
    owner = { authorization: `Bearer ${reg.json().data.token}` };
    workspaceId = reg.json().data.workspace.id;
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

  it('turns FFmpeg peak levels into 0-1 waveform bars', () => {
    const log = ['lavfi.astats.Overall.Peak_level=-inf', 'lavfi.astats.Overall.Peak_level=-30.000000', 'lavfi.astats.Overall.Peak_level=0.000000'].join('\n');
    expect(readPeaks(log)).toEqual([0, 0.5, 1]);
  });
});
