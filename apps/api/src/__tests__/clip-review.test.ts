import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { runCampaignEngine } from '../engines/campaign/service.js';
import { renderClipVersion, shiftTimings } from '../engines/editing/clip-versions.js';
import { produceClipMedia } from '../engines/editing/render-clip.js';

// Rendering needs FFmpeg and object storage; these tests replace only the media step and check what the
// version workflow does with its result.
vi.mock('../engines/editing/render-clip.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../engines/editing/render-clip.js')>(),
  produceClipMedia: vi.fn(),
}));
const media = vi.mocked(produceClipMedia);
const storage = { endpoint: 'http://storage.test', bucket: 'b', region: 'auto', accessKeyId: 'k', secretAccessKey: 's' } as never;

const DB_PATH = join(process.cwd(), 'data', 'test-clip-review.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Clip review and versions', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let workspaceId: string;
  let creatorId: string;

  /** A teammate with `role` in the owner's workspace. */
  async function teammate(role: string, email: string) {
    const reg = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: role, email, password: 'Password123', workspaceName: `${role} home`, termsAccepted: true,
    } });
    const userId = reg.json().data.user.id as string;
    await prisma.workspaceMember.create({ data: { workspaceId, userId, role } });
    return { authorization: `Bearer ${reg.json().data.token}`, 'x-workspace-id': workspaceId };
  }

  /** A finished clip with a stored video, as rendering leaves it. */
  async function readyClip(title = 'Rooftop escape') {
    const res = await app.inject({ method: 'POST', url: '/api/v1/clips/ingest', headers: owner, payload: {
      creatorId, sourceUrl: 'https://www.twitch.tv/videos/123', title, startSec: 10, endSec: 40,
      transcriptText: 'the crew escaped across the rooftops and got away clean.',
    } });
    expect(res.statusCode).toBe(201);
    const id = res.json().data.clip.id as string;
    await prisma.clipJob.update({ where: { id }, data: {
      outputMp4Path: `clips/${id}/v1.mp4`, sfxCuesJson: JSON.stringify([{ preset: 'WHOOSH', atSec: 2 }, { preset: 'HIT', atSec: 22 }]),
    } });
    return id;
  }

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
      name: 'Rev Owner', email: 'owner@review.test', password: 'Password123', workspaceName: 'Review Studio', termsAccepted: true,
    } });
    owner = { authorization: `Bearer ${reg.json().data.token}` };
    workspaceId = reg.json().data.workspace.id;
    const creator = await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: 'roofy', displayName: 'Roofy', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/roofy',
    } });
    creatorId = creator.json().data.id;
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('re-bases sound effects and speaker turns onto a new cut', () => {
    expect(JSON.parse(shiftTimings(JSON.stringify([{ preset: 'A', atSec: 2 }, { preset: 'B', atSec: 16 }]), 5, 10))).toEqual([]);
    expect(JSON.parse(shiftTimings(JSON.stringify([{ preset: 'A', atSec: 8 }]), 5, 10))).toEqual([{ preset: 'A', atSec: 3 }]);
    expect(JSON.parse(shiftTimings(JSON.stringify([{ start: 3, end: 9, speaker: 'S1' }]), 5, 10)))
      .toEqual([{ start: 0, end: 4, speaker: 'S1' }]);
  });

  it('queues an edit as a new version and refuses stale or overlapping edits', async () => {
    const clipId = await readyClip();
    const stale = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/versions`, headers: owner,
      payload: { baseVersion: 2, edits: { title: 'Nope' } } });
    expect(stale.statusCode).toBe(409);
    const tooLong = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/versions`, headers: owner,
      payload: { baseVersion: 1, edits: { trim: { startSec: 12, endSec: 20 }, captions: [{ startSec: 0, endSec: 9, text: 'Too late' }] } } });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json().error).toBe('A caption ends after the clip ends. Shorten it or make the clip longer.');
    const empty = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/versions`, headers: owner,
      payload: { baseVersion: 1, edits: {} } });
    expect(empty.statusCode).toBe(400);

    const edit = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/versions`, headers: owner, payload: {
      baseVersion: 1, notes: 'Tighter start',
      edits: { trim: { startSec: 15, endSec: 35 }, captionStyle: 'CLEAN_MINIMAL', title: 'Rooftop escape (tight)' },
    } });
    expect(edit.statusCode).toBe(202);
    expect(edit.json().data.version).toMatchObject({ version: 2, renderStatus: 'QUEUED' });
    const again = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/versions`, headers: owner,
      payload: { baseVersion: 1, edits: { title: 'Another' } } });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('A new version of this clip is still being made. Wait for it to finish.');

    const versions = await app.inject({ method: 'GET', url: `/api/v1/clips/${clipId}/versions`, headers: owner });
    expect(versions.json().data.currentVersion).toBe(1);
    expect(versions.json().data.versions.map((v: { version: number; kind: string }) => [v.version, v.kind]))
      .toEqual([[2, 'EDIT'], [1, 'ORIGINAL']]);
    expect(versions.json().data.versions[0].spec.changes).toEqual(['trim', 'captionStyle', 'title']);

    // The clip keeps showing version 1 while version 2 is made.
    const clip = await prisma.clipJob.findUniqueOrThrow({ where: { id: clipId } });
    expect(clip).toMatchObject({ currentVersion: 1, startSec: 10, outputMp4Path: `clips/${clipId}/v1.mp4` });
  });

  it('makes a rendered version current and sends it back to review; a failed one changes nothing', async () => {
    const clipId = await readyClip('Second roof');
    // An automatic clip's source starts where its recording section starts.
    await prisma.clipJob.update({ where: { id: clipId }, data: { approvalStatus: 'APPROVED', approvedAt: new Date(), sourceOffsetSec: 8 } });
    const failing = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/versions`, headers: owner,
      payload: { baseVersion: 1, edits: { trim: { startSec: 5, endSec: 30 } } } });
    expect(failing.statusCode).toBe(400);
    expect(failing.json().error).toBe('The clip cannot start before the part of the recording it was made from.');
    await prisma.clipJob.update({ where: { id: clipId }, data: { sourceOffsetSec: 0 } });
    const queued = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/versions`, headers: owner,
      payload: { baseVersion: 1, edits: { trim: { startSec: 5, endSec: 30 } } } });
    // Out of memory is the worker's trouble, not the version's: it waits for another try.
    media.mockRejectedValueOnce(Object.assign(new Error('Command failed: ffmpeg'), { cmd: 'ffmpeg', killed: false, signal: 'SIGKILL' }));
    const waiting = await renderClipVersion(prisma, queued.json().data.version.id, storage);
    expect(waiting).toMatchObject({ renderStatus: 'RUNNING', renderAttempts: 1, errorMessage: null });
    expect(await renderClipVersion(prisma, queued.json().data.version.id, storage)).toBeNull();
    await prisma.clipVersion.update({ where: { id: queued.json().data.version.id }, data: { updatedAt: new Date(Date.now() - 10 * 60_000) } });
    media.mockRejectedValueOnce(new Error('ffmpeg exploded'));
    const failed = await renderClipVersion(prisma, queued.json().data.version.id, storage);
    expect(failed).toMatchObject({ renderStatus: 'FAILED', errorMessage: 'Could not render the supplied MP4. Check its format and selected timestamps.' });
    expect(await prisma.clipJob.findUniqueOrThrow({ where: { id: clipId } }))
      .toMatchObject({ currentVersion: 1, approvalStatus: 'APPROVED', startSec: 10, executionStatus: 'COMPLETED' });

    const edit = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/versions`, headers: owner, payload: {
      baseVersion: 1, edits: { trim: { startSec: 15, endSec: 35 }, captions: [{ startSec: 0, endSec: 4, text: 'Over the edge.' }] },
    } });
    expect(edit.json().data.version.version).toBe(3);
    media.mockResolvedValueOnce({
      style: { id: null, spec: null }, objectKey: 'clips/v3.mp4', thumbnailKey: 'clips/v3.jpg', captionUpdate: { assScript: 'ASS', transcript: 'Over the edge.' },
      qualityIssue: undefined, durationSec: 20, footageLogos: null, notes: [],
    });
    const rendered = await renderClipVersion(prisma, edit.json().data.version.id, storage);
    expect(rendered).toMatchObject({ renderStatus: 'COMPLETED', outputKey: 'clips/v3.mp4', thumbnailKey: 'clips/v3.jpg' });
    const call = media.mock.calls.at(-1)!;
    expect(call[1]).toMatchObject({ startSec: 15, endSec: 35, durationSec: 20 });
    expect(call[5]).toEqual({ userCaptions: [{ startSec: 0, endSec: 4, text: 'Over the edge.' }] });
    expect(JSON.parse(call[1].sfxCuesJson)).toEqual([{ preset: 'HIT', atSec: 17 }]);

    const clip = await prisma.clipJob.findUniqueOrThrow({ where: { id: clipId } });
    expect(clip).toMatchObject({
      currentVersion: 3, startSec: 15, endSec: 35, durationSec: 20, outputMp4Path: 'clips/v3.mp4', thumbnailKey: 'clips/v3.jpg',
      approvalStatus: 'AWAITING_APPROVAL', approvedAt: null, transcript: 'Over the edge.', campaignEvaluatedAt: null,
    });
    expect(await prisma.engineEvent.count({ where: { subjectId: clipId, type: 'clip.ready' } })).toBeGreaterThan(0);
    await runCampaignEngine(prisma);
    const checked = await prisma.complianceResult.findFirstOrThrow({ where: { clipId } });
    expect(checked.clipVersion).toBe(3);

    // A finished version is never rendered twice.
    expect(await renderClipVersion(prisma, edit.json().data.version.id, storage)).toBeNull();
  });

  it('records every decision with its notes, and keeps a request for changes until a new version', async () => {
    const clipId = await readyClip('Third roof');
    const changes = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/decision`, headers: owner,
      payload: { decision: 'CHANGES_REQUESTED', notes: 'Start on the jump' } });
    expect(changes.statusCode).toBe(200);
    expect(changes.json().data.clip.approvalStatus).toBe('DRAFT');
    await runCampaignEngine(prisma);
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: clipId } })).approvalStatus).toBe('DRAFT');
    const approve = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/decision`, headers: owner, payload: { decision: 'APPROVED' } });
    expect(approve.statusCode).toBe(409);

    const reviews = await app.inject({ method: 'GET', url: `/api/v1/clips/${clipId}/reviews`, headers: owner });
    expect(reviews.json().data).toEqual([expect.objectContaining({
      action: 'REQUEST_CHANGES', notes: 'Start on the jump', clipVersion: 1, actorName: 'Rev Owner',
    })]);
    expect(await prisma.auditLog.count({ where: { entityId: clipId, action: 'CLIP_CHANGES_REQUESTED' } })).toBe(1);
  });

  it('regenerates at a new length centred on the same moment', async () => {
    const clipId = await readyClip('Fourth roof');
    const regen = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/regenerate`, headers: owner,
      payload: { baseVersion: 1, durationSec: 20 } });
    expect(regen.statusCode).toBe(202);
    const version = await prisma.clipVersion.findFirstOrThrow({ where: { clipId, version: 2 } });
    expect(version.kind).toBe('REGENERATE');
    expect(JSON.parse(version.editSpecJson)).toMatchObject({ startSec: 15, endSec: 35 });
    const events = await prisma.reviewEvent.findMany({ where: { clipId } });
    expect(events.map((e) => e.action)).toEqual(['REGENERATE']);
  });

  it('decides many clips at once and reports each one', async () => {
    const first = await readyClip('Bulk one');
    const second = await readyClip('Bulk two');
    await prisma.clipJob.update({ where: { id: second }, data: { approvalStatus: 'REJECTED' } });
    const bulk = await app.inject({ method: 'POST', url: '/api/v1/clips/bulk', headers: owner,
      payload: { action: 'APPROVE', clipIds: [first, second, 'not-a-clip'], notes: 'Batch' } });
    expect(bulk.statusCode).toBe(200);
    expect(bulk.json().data).toMatchObject({ succeeded: 1, failed: 2 });
    expect(bulk.json().data.results).toEqual([
      { clipId: first, ok: true },
      { clipId: second, ok: false, error: 'This clip is no longer waiting for review.' },
      { clipId: 'not-a-clip', ok: false, error: 'That clip no longer exists.' },
    ]);
  });

  it('hands the posts of a bulk approval to the worker instead of posting inside the request', async () => {
    // One more clip than the Free plan's monthly ten, so the tests after this one still have room.
    await prisma.workspace.update({ where: { id: workspaceId }, data: { monthlyClipLimit: { increment: 1 } } });
    const clipId = await readyClip('Bulk queued');
    const account = (platform: string) => prisma.socialAccount.create({ data: {
      workspaceId, platform, accountName: platform, accountHandle: `@${platform.toLowerCase()}`,
    } });
    const shorts = await account('YOUTUBE_SHORTS');
    const tiktok = await account('TIKTOK');
    const post = (socialAccountId: string, platform: string) => prisma.publishPost.create({ data: {
      workspaceId, clipJobId: clipId, socialAccountId, platform, captionText: 'Bulk', idempotencyKey: `bulk-${platform}`,
    } });
    const shortsPost = await post(shorts.id, 'YOUTUBE_SHORTS');
    const tiktokPost = await post(tiktok.id, 'TIKTOK');
    const before = Date.now();
    const bulk = await app.inject({ method: 'POST', url: '/api/v1/clips/bulk', headers: owner, payload: { action: 'APPROVE', clipIds: [clipId] } });
    expect(bulk.json().data).toMatchObject({ succeeded: 1, failed: 0 });
    // The approval says what it posted: the Shorts post goes out, TikTok waits in the inbox, nothing is held.
    expect(bulk.json().data.totals).toEqual({ published: 1, tiktokInbox: 1, held: 0 });
    const queued = await prisma.publishPost.findUniqueOrThrow({ where: { id: shortsPost.id } });
    expect(queued.status).toBe('SCHEDULED');
    expect(queued.scheduledFor!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(queued.scheduledFor!.getTime()).toBeLessThanOrEqual(Date.now());
    // Nothing was sent while the request ran.
    expect(await prisma.publishAttempt.count({ where: { postId: { in: [shortsPost.id, tiktokPost.id] } } })).toBe(0);
    // Without direct posting, TikTok waits for a person to send it to the TikTok inbox, as a single approval does.
    expect(await prisma.publishPost.findUniqueOrThrow({ where: { id: tiktokPost.id } }))
      .toMatchObject({ status: 'AWAITING_APPROVAL', errorMessage: expect.stringMatching(/TikTok inbox/) });
  });

  it('archives only settled clips and brings them back', async () => {
    const waiting = await readyClip('Archive waiting');
    const rejected = await readyClip('Archive rejected');
    await prisma.clipJob.update({ where: { id: rejected }, data: { approvalStatus: 'REJECTED' } });
    const archive = await app.inject({ method: 'POST', url: '/api/v1/clips/bulk', headers: owner,
      payload: { action: 'ARCHIVE', clipIds: [waiting, rejected] } });
    expect(archive.statusCode).toBe(200);
    // Only an approval reports post totals.
    expect(archive.json().data).not.toHaveProperty('totals');
    expect(archive.json().data.results).toEqual([
      { clipId: waiting, ok: false, error: 'This clip is waiting for a decision. Approve or reject it first.' },
      { clipId: rejected, ok: true },
    ]);
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: rejected } })).archivedAt).toBeInstanceOf(Date);
    // An archived clip cannot be changed until it is brought back.
    const edit = await app.inject({ method: 'POST', url: `/api/v1/clips/${rejected}/versions`, headers: owner,
      payload: { baseVersion: 1, edits: { title: 'While archived' } } });
    expect(edit.statusCode).toBe(409);
    expect(edit.json().error).toBe('This clip is archived. Bring it back from the archive first.');
    // A settled clip with a post still to go out stays.
    const approved = await readyClip('Archive approved');
    await prisma.clipJob.update({ where: { id: approved }, data: { approvalStatus: 'APPROVED' } });
    const post = await prisma.publishPost.findFirst({ where: { clipJobId: approved } });
    if (post) {
      await prisma.publishPost.update({ where: { id: post.id }, data: { status: 'SCHEDULED' } });
      const blocked = await app.inject({ method: 'POST', url: '/api/v1/clips/bulk', headers: owner,
        payload: { action: 'ARCHIVE', clipIds: [approved] } });
      expect(blocked.json().data.results[0].error).toBe('This clip still has posts waiting to go out. Cancel them first.');
    }
    const back = await app.inject({ method: 'POST', url: '/api/v1/clips/bulk', headers: owner,
      payload: { action: 'UNARCHIVE', clipIds: [rejected] } });
    expect(back.json().data).toMatchObject({ succeeded: 1, failed: 0 });
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: rejected } })).archivedAt).toBeNull();
    const audits = await prisma.auditLog.findMany({ where: { entityId: rejected, action: { in: ['CLIP_ARCHIVED', 'CLIP_UNARCHIVED'] } } });
    expect(audits.map((a) => a.action).sort()).toEqual(['CLIP_ARCHIVED', 'CLIP_UNARCHIVED']);
  });

  it('lets editors edit and operators review, and nothing more', async () => {
    const clipId = await readyClip('Roles roof');
    const editor = await teammate('EDITOR', 'editor@review.test');
    const operator = await teammate('OPERATOR', 'operator@review.test');
    const viewer = await teammate('VIEWER', 'viewer@review.test');

    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: editor });
    expect(me.json().data).toMatchObject({ workspaceRole: 'EDITOR', permissions: ['clip.edit'] });

    expect((await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/decision`, headers: editor,
      payload: { decision: 'APPROVED' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/versions`, headers: operator,
      payload: { baseVersion: 1, edits: { title: 'Operator edit' } } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/versions`, headers: viewer,
      payload: { baseVersion: 1, edits: { title: 'Viewer edit' } } })).statusCode).toBe(403);
    // Editors and operators cannot do MEMBER work such as adding creators.
    expect((await app.inject({ method: 'POST', url: '/api/v1/creators', headers: operator, payload: {
      handle: 'x', displayName: 'X', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/x',
    } })).statusCode).toBe(403);

    const edit = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/versions`, headers: editor,
      payload: { baseVersion: 1, edits: { title: 'Editor title' } } });
    expect(edit.statusCode).toBe(202);
    const decision = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/decision`, headers: operator,
      payload: { decision: 'REJECTED', notes: 'Off brand' } });
    expect(decision.statusCode).toBe(200);
    // Another workspace's clip is invisible.
    const outsider = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Out', email: 'out@review.test', password: 'Password123', workspaceName: 'Elsewhere', termsAccepted: true,
    } });
    const other = { authorization: `Bearer ${outsider.json().data.token}` };
    expect((await app.inject({ method: 'GET', url: `/api/v1/clips/${clipId}/versions`, headers: other })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/versions`, headers: other,
      payload: { baseVersion: 1, edits: { title: 'Hijack' } } })).statusCode).toBe(404);
  });
  it('saves a thumbs up or down on a clip, clears it, and checks who may rate', async () => {
    // The free plan's clip cap is spent by earlier tests, so rate a clip waiting for review that they made.
    const clipId = (await prisma.clipJob.findFirstOrThrow({ where: { workspaceId, approvalStatus: 'AWAITING_APPROVAL', archivedAt: null } })).id;
    const put = (headers: Record<string, string>, rating: unknown, id = clipId) =>
      app.inject({ method: 'PUT', url: `/api/v1/clips/${id}/rating`, headers, payload: { rating } });
    expect((await put(owner, 'UP')).statusCode).toBe(200);
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: clipId } })).rating).toBe('UP');
    expect((await put(owner, null)).statusCode).toBe(200);
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: clipId } })).rating).toBeNull();
    // A thumbs down can say why; the reason is kept and logged, and any other rating clears it.
    const down = await app.inject({ method: 'PUT', url: `/api/v1/clips/${clipId}/rating`, headers: owner, payload: { rating: 'DOWN', reason: 'ENDS_EARLY' } });
    expect(down.json().data).toMatchObject({ rating: 'DOWN', ratingReason: 'ENDS_EARLY' });
    expect(await prisma.auditLog.count({ where: { action: 'CLIP_DISLIKED', entityId: clipId } })).toBe(1);
    expect((await app.inject({ method: 'PUT', url: `/api/v1/clips/${clipId}/rating`, headers: owner, payload: { rating: 'UP', reason: 'ENDS_EARLY' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: `/api/v1/clips/${clipId}/rating`, headers: owner, payload: { rating: 'DOWN', reason: 'UGLY' } })).statusCode).toBe(400);
    expect((await put(owner, 'UP')).statusCode).toBe(200);
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: clipId } })).ratingReason).toBeNull();
    expect((await put(owner, 'MEH')).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: `/api/v1/clips/${clipId}/rating`, headers: owner, payload: {} })).statusCode).toBe(400);
    expect((await put(owner, 'DOWN', 'no-such-clip')).statusCode).toBe(404);
    const viewer = await teammate('VIEWER', 'viewer-rating@review.test');
    expect((await put(viewer, 'DOWN')).statusCode).toBe(403);
    // Rating records taste only; the clip's review state is untouched.
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: clipId } })).approvalStatus).toBe('AWAITING_APPROVAL');
  });
});
