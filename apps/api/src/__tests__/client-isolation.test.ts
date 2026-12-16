import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { purgeAccount } from '../services/data-deletion.js';

const DB_PATH = join(process.cwd(), 'data', 'test-client-isolation.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

type Headers = Record<string, string>;

// Two clients of one agency: each sees and approves only the clips of its own campaigns, and none of the
// agency's other data, whatever route it calls.
describe('Client isolation', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Headers;
  let workspaceId: string;
  let creatorId: string;
  let campaignA: string;
  let campaignB: string;
  let otherAgencyCampaign: string;
  let clipA: string;
  let clipB: string;
  let clipUnassigned: string;
  let clientA: Headers;
  let clientAUserId: string;
  let clientB: Headers;
  let clientBMemberId: string;

  async function register(name: string, email: string) {
    const reg = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name, email, password: 'Password123', workspaceName: `${name} home`, termsAccepted: true,
    } });
    expect(reg.statusCode).toBe(201);
    return reg.json().data as { token: string; user: { id: string }; workspace: { id: string } };
  }

  /** A finished clip waiting for approval, with a verdict for each campaign given. */
  async function readyClip(title: string, campaignIds: string[]) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/clips/ingest', headers: owner, payload: {
      creatorId, sourceUrl: 'https://www.twitch.tv/videos/123', title, startSec: 10, endSec: 40,
      transcriptText: 'the crew escaped across the rooftops and got away clean.',
    } });
    expect(res.statusCode).toBe(201);
    const id = res.json().data.clip.id as string;
    await prisma.clipJob.update({ where: { id }, data: {
      executionStatus: 'COMPLETED', compliancePassed: true, approvalStatus: 'AWAITING_APPROVAL', outputMp4Path: `clips/${id}/v1.mp4`,
    } });
    for (const campaignId of campaignIds) {
      await prisma.complianceResult.upsert({
        where: { clipId_campaignId: { clipId: id, campaignId } },
        update: { status: 'PASSED', score: 100 },
        create: { workspaceId, clipId: id, campaignId, status: 'PASSED', score: 100, ruleSetVersion: 1 },
      });
    }
    return id;
  }

  /** Invites `email` as a CLIENT of `campaignIds`, signs them up, verifies and accepts. */
  async function inviteClient(name: string, email: string, campaignIds: string[]) {
    const invite = await app.inject({
      method: 'POST', url: '/api/v1/workspace/members/invite', headers: owner,
      payload: { email, role: 'CLIENT', campaignIds },
    });
    expect(invite.statusCode).toBe(201);
    const user = await register(name, email);
    await prisma.user.update({ where: { id: user.user.id }, data: { emailVerifiedAt: new Date() } });
    const auth = { authorization: `Bearer ${user.token}` };
    const accept = await app.inject({
      method: 'POST', url: '/api/v1/workspace/invites/accept', headers: auth,
      payload: { token: invite.json().data.devInviteToken },
    });
    expect(accept.statusCode).toBe(200);
    expect(accept.json().data.role).toBe('CLIENT');
    return { headers: { ...auth, 'x-workspace-id': workspaceId }, memberId: accept.json().data.id as string, userId: user.user.id };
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

    const agency = await register('Agency Owner', 'owner@agency.test');
    owner = { authorization: `Bearer ${agency.token}` };
    workspaceId = agency.workspace.id;
    const creator = await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: 'roofy', displayName: 'Roofy', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/roofy',
    } });
    creatorId = creator.json().data.id;
    campaignA = (await prisma.campaign.create({ data: { workspaceId, name: 'Brand A launch', brand: 'Brand A' } })).id;
    campaignB = (await prisma.campaign.create({ data: { workspaceId, name: 'Brand B summer', brand: 'Brand B' } })).id;
    const other = await register('Other Agency', 'owner@other.test');
    otherAgencyCampaign = (await prisma.campaign.create({ data: { workspaceId: other.workspace.id, name: 'Not yours' } })).id;

    clipA = await readyClip('Brand A highlight', [campaignA]);
    clipB = await readyClip('Brand B highlight', [campaignB]);
    clipUnassigned = await readyClip('Internal only', []);

    const a = await inviteClient('Client A', 'client-a@brand-a.test', [campaignA]);
    clientA = a.headers;
    clientAUserId = a.userId;
    const b = await inviteClient('Client B', 'client-b@brand-b.test', [campaignB]);
    clientB = b.headers;
    clientBMemberId = b.memberId;
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('lists only the clips and campaigns assigned to each client', async () => {
    const a = await app.inject({ method: 'GET', url: '/api/v1/client/review', headers: clientA });
    expect(a.statusCode).toBe(200);
    expect(a.json().data.campaigns.map((c: { id: string }) => c.id)).toEqual([campaignA]);
    expect(a.json().data.clips.map((c: { id: string }) => c.id)).toEqual([clipA]);
    expect(a.json().data.clips[0].campaigns).toEqual([{ id: campaignA, status: 'PASSED', score: 100 }]);

    const b = await app.inject({ method: 'GET', url: '/api/v1/client/review', headers: clientB });
    expect(b.json().data.clips.map((c: { id: string }) => c.id)).toEqual([clipB]);
    // Nothing the client should not see travels in the payload.
    expect(JSON.stringify(b.json())).not.toMatch(/sourceUrl|creatorId|socialAccount|publishPost|planTier/);
  });

  it('shows a clip shared by two campaigns with only the verdict of the client\'s own campaign', async () => {
    const shared = await readyClip('Both brands', [campaignA, campaignB]);
    const a = await app.inject({ method: 'GET', url: '/api/v1/client/review', headers: clientA });
    const clip = a.json().data.clips.find((c: { id: string }) => c.id === shared);
    expect(clip.campaigns.map((c: { id: string }) => c.id)).toEqual([campaignA]);
    expect(clip.canDecide).toBe(false);
    // Deciding it would change Brand B's posts too, so the agency decides it.
    const decide = await app.inject({
      method: 'POST', url: `/api/v1/client/clips/${shared}/decision`, headers: clientA, payload: { decision: 'APPROVED' },
    });
    expect(decide.statusCode).toBe(409);
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: shared } })).approvalStatus).toBe('AWAITING_APPROVAL');
    await prisma.clipJob.update({ where: { id: shared }, data: { archivedAt: new Date() } });
  });

  it('refuses media links and decisions for another client\'s clip', async () => {
    for (const clipId of [clipB, clipUnassigned]) {
      const media = await app.inject({ method: 'GET', url: `/api/v1/client/clips/${clipId}/media-url`, headers: clientA });
      expect(media.statusCode).toBe(404);
      const decide = await app.inject({
        method: 'POST', url: `/api/v1/client/clips/${clipId}/decision`, headers: clientA, payload: { decision: 'APPROVED' },
      });
      expect(decide.statusCode).toBe(404);
    }
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: clipB } })).approvalStatus).toBe('AWAITING_APPROVAL');
    const own = await app.inject({ method: 'GET', url: `/api/v1/client/clips/${clipA}/media-url`, headers: clientA });
    expect(own.statusCode).toBe(200);
  });

  it('keeps every workspace route closed to a client', async () => {
    const reads = [
      '/api/v1/clips', '/api/v1/clips?view=list', '/api/v1/clips/summary', `/api/v1/clips/${clipB}`, `/api/v1/clips/${clipA}`, `/api/v1/clips/${clipB}/media-url`,
      `/api/v1/clips/${clipB}/reviews`, `/api/v1/clips/${clipB}/versions`, `/api/v1/clips/${clipB}/captions.vtt`,
      `/api/v1/clips/${clipB}/compliance`, `/api/v1/clips/${clipB}/editor`, '/api/v1/campaigns', `/api/v1/campaigns/${campaignB}`,
      `/api/v1/campaigns/${campaignB}/report`, '/api/v1/creators', '/api/v1/social-accounts', '/api/v1/publish-queue',
      '/api/v1/calendar', '/api/v1/analytics', '/api/v1/analytics/export', '/api/v1/workspace/members', '/api/v1/dashboard/summary',
      '/api/v1/billing/subscription', '/api/v1/api-keys', '/api/v1/notifications', '/api/v1/monitor/videos', '/api/v1/media-assets',
      '/api/v1/workspace/top-clip', '/api/v1/pipeline/status',
    ];
    for (const url of reads) {
      const res = await app.inject({ method: 'GET', url, headers: clientA });
      expect(res.statusCode, url).toBe(403);
    }
    const writes: [string, unknown][] = [
      [`/api/v1/clips/${clipB}/decision`, { decision: 'APPROVED' }],
      [`/api/v1/clips/${clipA}/decision`, { decision: 'APPROVED' }],
      ['/api/v1/clips/bulk', { action: 'APPROVE', clipIds: [clipB] }],
      [`/api/v1/clips/${clipB}/events`, { type: 'VIEW' }],
      ['/api/v1/compliance/evaluate', { clipId: clipB }],
    ];
    for (const [url, payload] of writes) {
      const res = await app.inject({ method: 'POST', url, headers: clientA, payload: payload as object });
      expect(res.statusCode, url).toBe(403);
    }
  });

  it('lets a client approve its own clip, recorded under the client\'s name', async () => {
    const res = await app.inject({
      method: 'POST', url: `/api/v1/client/clips/${clipA}/decision`, headers: clientA,
      payload: { decision: 'APPROVED', notes: 'Looks great' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.approvalStatus).toBe('APPROVED');
    const review = await prisma.reviewEvent.findFirst({ where: { clipId: clipA, action: 'APPROVE' } });
    expect(review?.actorId).toBe(clientAUserId);
  });

  it('keeps account routes open and shows the client only the agency name', async () => {
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: clientA });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.workspaceRole).toBe('CLIENT');
    expect(me.json().data.workspace).toEqual({ id: workspaceId, name: 'Agency Owner home' });
    expect(me.json().data.plan).toBeNull();
    expect(me.json().data.workspaces.map((w: { role: string }) => w.role)).toEqual(['OWNER', 'CLIENT']);
    for (const url of ['/api/v1/account/notifications', '/api/v1/auth/2fa/status', '/api/v1/account/deletion']) {
      expect((await app.inject({ method: 'GET', url, headers: clientA })).statusCode, url).toBe(200);
    }
  });

  it('lets admins change a client\'s campaigns, but only to campaigns of their own workspace', async () => {
    const foreign = await app.inject({
      method: 'PUT', url: `/api/v1/workspace/members/${clientBMemberId}/campaigns`, headers: owner,
      payload: { campaignIds: [otherAgencyCampaign] },
    });
    expect(foreign.statusCode).toBe(400);
    const foreignInvite = await app.inject({
      method: 'POST', url: '/api/v1/workspace/members/invite', headers: owner,
      payload: { email: 'sneaky@client.test', role: 'CLIENT', campaignIds: [otherAgencyCampaign] },
    });
    expect(foreignInvite.statusCode).toBe(400);
    const byClient = await app.inject({
      method: 'PUT', url: `/api/v1/workspace/members/${clientBMemberId}/campaigns`, headers: clientA,
      payload: { campaignIds: [campaignA, campaignB] },
    });
    expect(byClient.statusCode).toBe(403);

    const swap = await app.inject({
      method: 'PUT', url: `/api/v1/workspace/members/${clientBMemberId}/campaigns`, headers: owner,
      payload: { campaignIds: [campaignA] },
    });
    expect(swap.statusCode).toBe(200);
    const b = await app.inject({ method: 'GET', url: '/api/v1/client/review', headers: clientB });
    expect(b.json().data.clips.map((c: { id: string }) => c.id)).toEqual([clipA]);
    const media = await app.inject({ method: 'GET', url: `/api/v1/client/clips/${clipB}/media-url`, headers: clientB });
    expect(media.statusCode).toBe(404);

    const members = await app.inject({ method: 'GET', url: '/api/v1/workspace/members', headers: owner });
    const member = members.json().data.find((m: { id: string }) => m.id === clientBMemberId);
    expect(member.campaignIds).toEqual([campaignA]);
  });

  it('drops a client\'s campaigns when its role changes', async () => {
    const promote = await app.inject({
      method: 'PATCH', url: `/api/v1/workspace/members/${clientBMemberId}/role`, headers: owner, payload: { role: 'VIEWER' },
    });
    expect(promote.statusCode).toBe(200);
    expect(await prisma.clientCampaignAccess.count({ where: { memberId: clientBMemberId } })).toBe(0);
    const clientRoute = await app.inject({ method: 'GET', url: '/api/v1/client/review', headers: clientB });
    expect(clientRoute.statusCode).toBe(403);
  });

  it('never makes a client the owner when the last owner deletes their account', async () => {
    const agency = await register('Solo Agency', 'solo@agency.test');
    const soloWorkspace = agency.workspace.id;
    const client = await register('Solo Client', 'solo-client@brand.test');
    await prisma.workspaceMember.create({ data: { workspaceId: soloWorkspace, userId: client.user.id, role: 'CLIENT' } });
    await prisma.user.update({ where: { id: agency.user.id }, data: { deletionScheduledAt: new Date() } });
    expect(await purgeAccount(prisma, agency.user.id, async () => {})).toBe(true);
    const left = await prisma.workspaceMember.findMany({ where: { workspaceId: soloWorkspace } });
    expect(left.map((m) => m.role)).toEqual(['CLIENT']);
  });
});
