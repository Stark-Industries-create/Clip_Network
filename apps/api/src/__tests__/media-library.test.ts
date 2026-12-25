import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { detectLogos, getLogoVisionConfig, parseLogoAnswer } from '../integrations/logo-vision.js';
import { downloadStockClip, findStockClip, isPexelsMediaUrl } from '../integrations/stock-footage.js';

const DB_PATH = join(process.cwd(), 'data', 'test-media-library.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Media library, stock footage and logo detection', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let workspaceId: string;
  const stored = new Map<string, number>();

  beforeAll(async () => {
    vi.stubEnv('S3_ENDPOINT', 'https://storage.example');
    vi.stubEnv('S3_BUCKET', 'media');
    vi.stubEnv('S3_ACCESS_KEY_ID', 'k');
    vi.stubEnv('S3_SECRET_ACCESS_KEY', 's');
    // Storage stand-in: HEAD answers with the size of "uploaded" keys, DELETE removes them.
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const key = decodeURIComponent(url.pathname.replace(/^\/media\//, ''));
      if (url.origin === 'https://storage.example' && init?.method === 'HEAD') {
        return stored.has(key) ? new Response(null, { headers: { 'content-length': String(stored.get(key)) } }) : new Response(null, { status: 404 });
      }
      if (url.origin === 'https://storage.example' && init?.method === 'DELETE') { stored.delete(key); return new Response(null, { status: 204 }); }
      // What the workspace stores, read for its plan's storage limit.
      if (url.origin === 'https://storage.example' && url.searchParams.has('list-type')) return new Response('<ListBucketResult></ListBucketResult>');
      return new Response('unexpected', { status: 500 });
    }));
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
      name: 'Media Owner', email: 'owner@media.test', password: 'Password123', workspaceName: 'Media Studio', termsAccepted: true,
    } });
    workspaceId = reg.json().data.workspace.id;
    owner = { authorization: `Bearer ${reg.json().data.token}`, 'x-workspace-id': workspaceId };
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('uploads, lists and removes music, effects and footage the workspace owns', async () => {
    const big = await app.inject({ method: 'POST', url: '/api/v1/media-assets/upload-url', headers: owner,
      payload: { kind: 'SFX', contentType: 'audio/wav', sizeBytes: 50 * 1024 * 1024 } });
    expect(big.json().error).toBe('This file is too large. The limit is 5 MB.');
    const wrongType = await app.inject({ method: 'POST', url: '/api/v1/media-assets/upload-url', headers: owner,
      payload: { kind: 'BROLL', contentType: 'audio/mpeg', sizeBytes: 1000 } });
    expect(wrongType.json().error).toBe('Upload an MP4, MOV, PNG or JPEG.');
    for (const [contentType, suffix] of [['image/png', '.png'], ['image/jpeg', '.jpg']]) {
      const screenshot = await app.inject({ method: 'POST', url: '/api/v1/media-assets/upload-url', headers: owner,
        payload: { kind: 'BROLL', contentType, sizeBytes: 1000 } });
      expect(screenshot.json().data.objectKey.endsWith(suffix)).toBe(true);
    }
    const signed = await app.inject({ method: 'POST', url: '/api/v1/media-assets/upload-url', headers: owner,
      payload: { kind: 'MUSIC', contentType: 'audio/mpeg', sizeBytes: 4000 } });
    expect(signed.statusCode).toBe(200);
    const { objectKey, uploadUrl } = signed.json().data as { objectKey: string; uploadUrl: string };
    expect(objectKey).toMatch(new RegExp(`^workspaces/${workspaceId}/media/music/[\\w-]+\\.mp3$`));
    expect(uploadUrl).toContain('X-Amz-Signature');

    const body = { kind: 'MUSIC', objectKey, name: 'Upbeat bed', tags: ['Upbeat'], licenseNote: 'Bought from a music library, licence 123', rightsConfirmed: true };
    // Not uploaded yet: refused.
    expect((await app.inject({ method: 'POST', url: '/api/v1/media-assets', headers: owner, payload: body })).json().error)
      .toBe('The upload did not finish. Try uploading the file again.');
    stored.set(objectKey, 4000);
    const created = await app.inject({ method: 'POST', url: '/api/v1/media-assets', headers: owner, payload: body });
    expect(created.statusCode).toBe(201);
    expect(created.json().data).toMatchObject({ kind: 'MUSIC', name: 'Upbeat bed', tags: ['upbeat'], contentType: 'audio/mpeg', sizeBytes: 4000 });
    // Without confirming the rights, or with another workspace's key: refused.
    expect((await app.inject({ method: 'POST', url: '/api/v1/media-assets', headers: owner,
      payload: { ...body, rightsConfirmed: false } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/v1/media-assets', headers: owner,
      payload: { ...body, objectKey: 'workspaces/other/media/music/x.mp3' } })).json().error).toBe('That upload does not belong to this workspace.');

    const list = await app.inject({ method: 'GET', url: '/api/v1/media-assets?kind=MUSIC', headers: owner });
    expect(list.json().data).toMatchObject({ storageReady: true, stockFootage: false });
    expect(list.json().data.assets).toHaveLength(1);
    const id = created.json().data.id as string;
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/media-assets/${id}`, headers: owner })).statusCode).toBe(200);
    expect(stored.has(objectKey)).toBe(false);
    const audit = await prisma.auditLog.findMany({ where: { entityId: id } });
    expect(audit.map((row) => row.action).sort()).toEqual(['MEDIA_ASSET_ADDED', 'MEDIA_ASSET_REMOVED']);
  });

  it('finds portrait stock footage on Pexels and never downloads from other hosts', async () => {
    expect(isPexelsMediaUrl('https://videos.pexels.com/video-files/1/a.mp4')).toBe(true);
    expect(isPexelsMediaUrl('https://evil.example/pexels.com/a.mp4')).toBe(false);
    expect(isPexelsMediaUrl('http://videos.pexels.com/a.mp4')).toBe(false);
    vi.stubEnv('PEXELS_API_KEY', 'p'.repeat(40));
    const search = vi.fn(async () => Response.json({ videos: [
      { id: 1, duration: 2, video_files: [{ link: 'https://videos.pexels.com/1.mp4', height: 1280, file_type: 'video/mp4' }] },
      { id: 2, duration: 9, video_files: [
        { link: 'https://evil.example/2.mp4', height: 1280, file_type: 'video/mp4' },
        { link: 'https://videos.pexels.com/2-hd.mp4', height: 1920, file_type: 'video/mp4' },
        { link: 'https://videos.pexels.com/2-sd.mp4', height: 1280, file_type: 'video/mp4' },
      ] },
    ] }));
    expect(await findStockClip('rocket launch', search as never)).toEqual({ url: 'https://videos.pexels.com/2-sd.mp4', id: 2 });
    expect(String((search.mock.calls[0] as unknown as [URL])[0])).toContain('orientation=portrait');
    const directory = mkdtempSync(join(tmpdir(), 'clip-network-stock-'));
    try {
      const offsite = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/x.mp4' } }));
      await expect(downloadStockClip('https://videos.pexels.com/2-sd.mp4', join(directory, 'b.mp4'), offsite as never)).rejects.toThrow('off Pexels');
      const ok = vi.fn(async () => new Response('video-bytes'));
      await downloadStockClip('https://videos.pexels.com/2-sd.mp4', join(directory, 'b.mp4'), ok as never);
      expect(readFileSync(join(directory, 'b.mp4'), 'utf8')).toBe('video-bytes');
    } finally {
      rmSync(directory, { recursive: true, force: true });
      vi.stubEnv('PEXELS_API_KEY', '');
    }
  });

  it('asks a vision model for logos and reads only well-formed answers', async () => {
    expect(getLogoVisionConfig({})).toBeNull();
    expect(getLogoVisionConfig({ LOGO_VISION_URL: 'http://insecure.example', LOGO_VISION_API_KEY: 'k', LOGO_VISION_MODEL: 'm' })).toBeNull();
    const config = getLogoVisionConfig({ LOGO_VISION_URL: 'https://vision.example/v1/', LOGO_VISION_API_KEY: 'key', LOGO_VISION_MODEL: 'gpt-4o-mini' })!;
    expect(config.baseUrl).toBe('https://vision.example/v1');
    expect(parseLogoAnswer('```json\n{"logos":[{"name":"Acme","frame":2},{"name":"","frame":1},{"name":"X","frame":9}]}\n```', [1, 5, 9]))
      .toEqual([{ name: 'Acme', atSec: 5 }]);
    expect(parseLogoAnswer('no idea', [1])).toBeNull();
    const model = vi.fn(async (_url: string, init: RequestInit) => {
      const sent = JSON.parse(String(init.body)) as { messages: { content: { type: string; text?: string }[] }[] };
      expect(sent.messages[0]!.content.filter((part) => part.type === 'image_url')).toHaveLength(2);
      expect(sent.messages[0]!.content[0]!.text).toContain('"Acme"');
      return Response.json({ choices: [{ message: { content: '{"logos":[{"name":"Acme","frame":1}]}' } }] });
    });
    const seen = await detectLogos(config, [{ atSec: 2, jpeg: Buffer.from('a') }, { atSec: 6, jpeg: Buffer.from('b') }], ['Acme'], model as never);
    expect(seen).toEqual([{ name: 'Acme', atSec: 2 }]);
    expect(String(model.mock.calls[0]![0])).toBe('https://vision.example/v1/chat/completions');
  });
});
