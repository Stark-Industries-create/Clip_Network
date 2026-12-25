import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { builtInEditingStyle, FREE_EDITING_STYLES, FREE_PLAN_CHANGE, MATCH_STYLE_ID, planFor, PREVIOUS_FREE_PLAN, SAAS_PLANS } from '@clip-network/shared';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { styleForClip } from '../engines/editing/editing-styles.js';
import { ensureCurrentBillingPeriod, watchFromNow, withEffectiveLimits } from '../billing-period.js';
import { scanWorkspaceChannels } from '../engines/editing/channel-monitor.js';
import { setAsideUnasked } from '../engines/editing/source-automation.js';
import { autoApproveClips } from '../engines/distribution/pipeline.js';
import { autoPublishAllowed } from '../engines/distribution/publish-clip.js';
import { gmailInbox, isThrowawayEmail, SAME_INBOX_MESSAGE, signupRefusal, THROWAWAY_EMAIL_MESSAGE } from '../services/signup-checks.js';

const DB_PATH = join(process.cwd(), 'data', 'test-plan-boundaries.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
/** Signed up after the change, so the new Free plan applies whatever day the tests run. */
const NEW = new Date('2026-12-27T00:00:00Z');
const EARLY = new Date('2026-12-01T00:00:00Z');

describe('planFor', () => {
  it('keeps the earlier Free limits for existing workspaces until 1 January 2027, and for nobody after', () => {
    const before = new Date(FREE_PLAN_CHANGE.at - 1000);
    const after = new Date(FREE_PLAN_CHANGE.at);
    expect(planFor({ planTier: 'FREE', createdAt: EARLY }, before)).toBe(PREVIOUS_FREE_PLAN);
    expect(planFor({ planTier: 'FREE', createdAt: EARLY }, after)).toBe(SAAS_PLANS.FREE);
    expect(planFor({ planTier: 'FREE', createdAt: NEW }, before)).toBe(SAAS_PLANS.FREE);
    expect(planFor({ planTier: 'STARTER', createdAt: EARLY }, before)).toBe(SAAS_PLANS.STARTER);
    expect(planFor({ planTier: 'UNKNOWN' }, before)).toBe(SAAS_PLANS.FREE);
  });

  it('gives every plan up more than the one below it', () => {
    const plans = [SAAS_PLANS.FREE, SAAS_PLANS.STARTER, SAAS_PLANS.PRO, SAAS_PLANS.ENTERPRISE];
    for (let i = 1; i < plans.length; i++) {
      for (const key of ['monthlyClipLimit', 'monthlyAnalysisHours', 'maxCreators', 'maxSocialAccounts', 'maxRecordingHours'] as const) {
        expect(plans[i]![key]).toBeGreaterThan(plans[i - 1]![key]);
      }
    }
    expect(plans.map((plan) => plan.automation)).toEqual([false, true, true, true]);
    expect(plans.map((plan) => plan.editingStyles)).toEqual([FREE_EDITING_STYLES, null, null, null]);
    expect(PREVIOUS_FREE_PLAN.editingStyles).toBeNull();
    // Watching channels ended on every Free workspace at once; Autopilot and posting times stay until the change.
    expect(PREVIOUS_FREE_PLAN).toMatchObject({ automation: true, watching: false });
    expect(plans.map((plan) => plan.watching)).toEqual([false, true, true, true]);
    for (const id of FREE_EDITING_STYLES) expect(builtInEditingStyle(id)?.id).toBe(id);
  });
});

describe('sign-up checks', () => {
  it('knows throwaway inboxes and Gmail spellings', () => {
    expect(isThrowawayEmail('a@mailinator.com')).toBe(true);
    expect(isThrowawayEmail('a@x.mailinator.com')).toBe(true);
    expect(isThrowawayEmail('a@notmailinator.com')).toBe(false);
    expect(gmailInbox('J.Doe+clips@googlemail.com')).toBe('jdoe');
    expect(gmailInbox('j.doe@example.com')).toBeNull();
  });
});

describe('Plan boundaries', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let headers: Record<string, string>;
  let workspaceId: string;

  const register = (email: string) => app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
    name: 'Plan Owner', email, password: 'Password123', workspaceName: 'Plan Studio', termsAccepted: true,
  } });
  const setPlan = (planTier: string, createdAt = NEW) => prisma.workspace.update({ where: { id: workspaceId }, data: { planTier, createdAt, subscriptionStatus: 'ACTIVE' } });
  const creator = (handle: string, data: Record<string, unknown> = {}) => prisma.creatorAccount.create({ data: {
    workspaceId, handle, displayName: handle, platform: 'TWITCH', channelUrl: `https://www.twitch.tv/${handle}`, ...data,
  } });
  const replays = (...ids: string[]) => async () => ids.map((id) => ({
    externalVideoId: id, title: id, videoUrl: `https://www.twitch.tv/videos/${id}`, publishedAt: new Date(), streamStatus: 'REPLAY' as const, durationSec: 3600,
  }));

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
    const reg = await register('plan.owner@gmail.com');
    headers = { authorization: `Bearer ${reg.json().data.token}` };
    workspaceId = reg.json().data.workspace.id;
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('refuses a second account on the same Gmail inbox and throwaway addresses, and lets everyone else in', async () => {
    const again = await register('planowner+2@googlemail.com');
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe(SAME_INBOX_MESSAGE);
    const throwaway = await register('someone@mailinator.com');
    expect(throwaway.statusCode).toBe(400);
    expect(throwaway.json().error).toBe(THROWAWAY_EMAIL_MESSAGE);
    expect(await signupRefusal(prisma, 'plan.owners@gmail.com')).toBeNull();
    expect(await signupRefusal(prisma, 'planowner@example.com')).toBeNull();
    // Google proves the inbox: an account nobody confirmed does not block its real owner.
    expect(await signupRefusal(prisma, 'planowner@gmail.com', { google: true })).toBeNull();
  });

  it('keeps automatic work for paid plans, and says so with the plan limit answer', async () => {
    await setPlan('FREE');
    const channel = await creator('gates', { watchNewRecordings: false });
    const watch = () => app.inject({ method: 'POST', url: `/api/v1/creators/${channel.id}/watch`, headers, payload: { enabled: true } });
    const autopilot = (payload: object) => app.inject({ method: 'PATCH', url: '/api/v1/workspace/automation', headers, payload });
    for (const res of [await watch(), await autopilot({ autoPublishEnabled: true, autoApproveAfterHours: 2 }), await autopilot({ clipMode: 'AUTOPILOT' })]) {
      expect(res.statusCode).toBe(402);
      expect(res.json()).toMatchObject({ errorCode: 'PLAN_LIMIT_REACHED', error: expect.stringContaining('Starter') });
    }
    // Turning it off is always allowed.
    expect((await autopilot({ autoPublishEnabled: false, autoApproveAfterHours: null })).statusCode).toBe(200);

    await setPlan('STARTER');
    expect((await watch()).statusCode).toBe(200);
    expect((await autopilot({ autoPublishEnabled: true, autoApproveAfterHours: 0, clipMode: 'AUTOPILOT' })).statusCode).toBe(200);
    expect(await autoPublishAllowed(prisma, workspaceId)).toBe(true);

    // Back on Free the choice is kept but does nothing, so an upgrade brings it back.
    await setPlan('FREE');
    expect(await autoPublishAllowed(prisma, workspaceId)).toBe(false);
    expect(await autoApproveClips(prisma, workspaceId)).toEqual([]);
    expect(await ensureCurrentBillingPeriod(prisma, workspaceId)).toMatchObject({ autoPublishEnabled: false, autoApproveAfterHours: null, clipMode: 'MOMENTS' });
    expect(await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } })).toMatchObject({ autoPublishEnabled: true, autoApproveAfterHours: 0, clipMode: 'AUTOPILOT' });
    const listed = await app.inject({ method: 'GET', url: '/api/v1/creators', headers });
    expect(listed.json().data.find((c: { id: string }) => c.id === channel.id).watchNewRecordings).toBe(false);
    await prisma.creatorAccount.deleteMany({ where: { workspaceId } });
  });

  it('gives Free a few styles: the rest are shown locked, refused when chosen, and come back with an upgrade', async () => {
    const [free] = FREE_EDITING_STYLES;
    const paid = 'builtin:night-frame';
    const list = async () => (await app.inject({ method: 'GET', url: '/api/v1/editing-styles', headers })).json().data;
    const setDefault = (editingStyleId: string | null) => app.inject({ method: 'PUT', url: '/api/v1/workspace/editing-style', headers, payload: { editingStyleId } });
    const own = (name: string) => app.inject({ method: 'POST', url: '/api/v1/editing-styles', headers, payload: { name, spec: builtInEditingStyle(free)!.spec } });

    await setPlan('STARTER');
    expect((await list()).builtIn.some((s: { locked: boolean }) => s.locked)).toBe(false);
    expect((await setDefault(paid)).statusCode).toBe(200);
    const mine = (await own('Mine')).json().data.id as string;
    const channel = await creator('styles', { editingStyleId: mine });

    await setPlan('FREE');
    const shown = await list();
    expect(shown.builtIn.filter((s: { locked: boolean }) => !s.locked).map((s: { id: string }) => s.id).sort()).toEqual([...FREE_EDITING_STYLES].sort());
    expect(shown).toMatchObject({ defaultStyleId: free, ownStyles: false, custom: [{ id: mine, locked: true }] });

    const patch = (editingStyleId: string | null) => app.inject({ method: 'PATCH', url: `/api/v1/creators/${channel.id}`, headers, payload: { editingStyleId } });
    const spec = builtInEditingStyle(free)!.spec;
    const rights = { rightsConfirmed: true, style: { editingStyleId: paid } };
    for (const res of [
      await setDefault(paid), await setDefault(MATCH_STYLE_ID), await own('Another'), await patch(paid),
      await app.inject({ method: 'PUT', url: `/api/v1/editing-styles/${mine}`, headers, payload: { name: 'Mine', spec } }),
      await app.inject({ method: 'POST', url: '/api/v1/replays', headers, payload: { url: 'https://www.twitch.tv/videos/1', ...rights } }),
      await app.inject({ method: 'POST', url: '/api/v1/creators', headers, payload: { handle: 'other', displayName: 'Other', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/other', editingStyleId: paid } }),
    ]) {
      expect(res.statusCode).toBe(402);
      expect(res.json()).toMatchObject({ errorCode: 'PLAN_LIMIT_REACHED', error: expect.stringContaining('part of Starter') });
    }
    // The settings form sends the stored style back unchanged, and a style on the plan is always fine.
    expect((await patch(mine)).statusCode).toBe(200);
    expect((await setDefault(free)).statusCode).toBe(200);
    await prisma.workspace.update({ where: { id: workspaceId }, data: { defaultEditingStyleId: paid } });

    // A new clip uses a Free style; one already made keeps its own, whatever the plan is.
    const unmade = { workspaceId, editingStyleId: null, styleJson: null };
    const made = { workspaceId, editingStyleId: paid, styleJson: JSON.stringify(builtInEditingStyle(paid)!.spec) };
    expect((await styleForClip(prisma, unmade, mine)).id).toBe(free);
    expect((await styleForClip(prisma, unmade, null)).id).toBe(free);
    expect((await styleForClip(prisma, made, mine)).id).toBe(paid);

    const clip = await prisma.clipJob.create({ data: { workspaceId, creatorId: channel.id, sourceUrl: 'https://www.twitch.tv/videos/1', title: 'A clip', startSec: 0, endSec: 20,
      durationSec: 20, transcript: 'x', executionStatus: 'COMPLETED', approvalStatus: 'PENDING', layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '',
      outputMp4Path: 'x.mp4', compliancePassed: true, complianceScore: 90, complianceReportJson: '{}', editingStyleId: paid, styleJson: made.styleJson } });
    const version = (editingStyleId: string) => app.inject({ method: 'POST', url: `/api/v1/clips/${clip.id}/versions`, headers, payload: { baseVersion: 1, edits: { editingStyleId } } });
    expect((await version('builtin:comedy')).statusCode).toBe(402);
    expect((await app.inject({ method: 'POST', url: `/api/v1/clips/${clip.id}/reuse-style`, headers })).statusCode).toBe(402);
    expect((await version(paid)).statusCode).toBe(202);

    // The stored choices were kept, so the upgrade brings them back.
    await setPlan('STARTER');
    expect((await styleForClip(prisma, unmade, mine)).id).toBe(mine);
    expect((await list()).defaultStyleId).toBe(paid);
    await prisma.clipJob.deleteMany({ where: { workspaceId } });
    await prisma.creatorAccount.deleteMany({ where: { workspaceId } });
  });

  it('refuses a posting time on Free, and moves a post that already has one', async () => {
    await setPlan('FREE');
    const channel = await creator('posts');
    const account = await prisma.socialAccount.create({ data: { workspaceId, platform: 'X', accountName: 'x', accountHandle: '@x' } });
    const clip = await prisma.clipJob.create({ data: { workspaceId, creatorId: channel.id, sourceUrl: 'https://www.twitch.tv/videos/1', title: 'A clip', startSec: 0, endSec: 20,
      durationSec: 20, transcript: 'x', executionStatus: 'COMPLETED', approvalStatus: 'APPROVED', layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '',
      compliancePassed: true, complianceScore: 90, complianceReportJson: '{}' } });
    const later = new Date(Date.now() + 86_400_000).toISOString();
    const post = await app.inject({ method: 'POST', url: `/api/v1/clips/${clip.id}/posts`, headers, payload: { socialAccountIds: [account.id], scheduledFor: later } });
    expect(post.statusCode).toBe(402);
    expect(post.json().error).toContain('Picking a posting time is part of Starter');
    const decision = await app.inject({ method: 'POST', url: `/api/v1/clips/${clip.id}/decision`, headers, payload: { decision: 'APPROVED', scheduledFor: later } });
    expect(decision.statusCode).toBe(402);
    const scheduled = await prisma.publishPost.create({ data: { workspaceId, clipJobId: clip.id, socialAccountId: account.id, platform: 'X', captionText: '', idempotencyKey: 'plan-boundaries',
      status: 'SCHEDULED', scheduledFor: new Date(Date.now() + 3_600_000) } });
    const moved = await app.inject({ method: 'PATCH', url: `/api/v1/publish-queue/${scheduled.id}`, headers, payload: { scheduledFor: later } });
    expect(moved.statusCode).toBe(200);
    await prisma.clipJob.deleteMany({ where: { workspaceId } });
    await prisma.creatorAccount.deleteMany({ where: { workspaceId } });
  });

  it('on Free starts the newest video of a channel just added, then leaves later ones for the person to pick', async () => {
    await setPlan('FREE');
    const channel = await creator('scans');
    const scan = (ids: string[], userId?: string) => scanWorkspaceChannels({ prisma, workspaceId, discoverReplays: replays(...ids), ...(userId ? { userId } : {}) });
    const states = async () => Object.fromEntries((await prisma.channelVideo.findMany({ where: { creatorId: channel.id } })).map((v) => [v.externalVideoId, v.detectionStatus]));
    await scan(['102', '101']);
    expect(await states()).toEqual({ 102: 'DETECTED', 101: 'SKIPPED' });
    // It counts as asked for, so setting aside automatic finds leaves it alone.
    expect(await setAsideUnasked(prisma, workspaceId)).toBe(0);

    // The worker does not read the channel again by itself.
    expect((await scan(['103', '102']))?.creatorsScanned).toBe(0);
    // Someone pressing Scan lists what is new, without starting it.
    await scan(['103', '102'], 'someone');
    expect(await states()).toEqual({ 103: 'SKIPPED', 102: 'DETECTED', 101: 'SKIPPED' });

    await setPlan('STARTER');
    await scan(['104', '103']);
    expect((await states())['104']).toBe('DETECTED');
    // Found by watching: once the plan stops watching, it waits for the person instead of using their hours.
    await setPlan('FREE');
    expect(await setAsideUnasked(prisma, workspaceId)).toBe(1);
    expect(await states()).toMatchObject({ 104: 'SKIPPED', 102: 'DETECTED' });

    // Upgrading later does not start everything published in between.
    await watchFromNow(prisma, workspaceId);
    expect((await prisma.creatorAccount.findUniqueOrThrow({ where: { id: channel.id } })).watchStartedAt).not.toBeNull();
  });

  it('sets aside a stalled automatic recording, but finishes one already paid for and leaves a running one', async () => {
    await setPlan('FREE', EARLY);
    const channel = await creator('leftovers', { autoMonitorEnabled: true });
    const recording = (id: string, data: Record<string, unknown>) => prisma.channelVideo.create({ data: {
      workspaceId, creatorId: channel.id, externalVideoId: id, title: id, videoUrl: `https://www.twitch.tv/videos/${id}`, detectionStatus: 'DETECTED', ...data,
    } });
    const now = Date.now();
    await recording('stalled', { analysisStartedAt: new Date(now - 3_600_000), nextAutomationAttemptAt: new Date(now - 60_000) });
    await recording('running', { analysisStartedAt: new Date(now), nextAutomationAttemptAt: new Date(now + 600_000) });
    await recording('paid', { analysisCostJson: '{"recordingSec":60}' });
    expect(await setAsideUnasked(prisma, workspaceId)).toBe(1);
    const after = Object.fromEntries((await prisma.channelVideo.findMany({ where: { creatorId: channel.id } })).map((v) => [v.externalVideoId, [v.detectionStatus, Boolean(v.requestedAt)]]));
    expect(after).toEqual({ stalled: ['SKIPPED', false], running: ['DETECTED', false], paid: ['DETECTED', true] });
    const watch = await app.inject({ method: 'POST', url: `/api/v1/creators/${channel.id}/watch`, headers, payload: { enabled: true } });
    expect(watch.statusCode).toBe(402);
  });

  it('shows the limits that apply now and the day they change', async () => {
    const before = new Date('2026-12-28T00:00:00Z');
    const early = await setPlan('FREE', EARLY);
    expect(await withEffectiveLimits(prisma, early, before)).toMatchObject({ automation: true, watching: false, planChangesAt: '2027-01-01T00:00:00.000Z', limits: { maxSocialAccounts: 2 } });
    expect(await withEffectiveLimits(prisma, early, new Date('2027-01-02T00:00:00Z'))).toMatchObject({ automation: false, planChangesAt: null, limits: { maxSocialAccounts: 1 } });
  });
});
