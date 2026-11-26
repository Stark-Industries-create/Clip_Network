import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { combineCampaignResults, evaluateCampaignRules, type CampaignClipFacts, type CampaignRuleInput } from '@clip-network/shared';
import { buildServer } from '../server.js';
import { runCampaignEngine } from '../engines/campaign/service.js';
import { autoApproveClips } from '../engines/distribution/pipeline.js';

const DB_PATH = join(process.cwd(), 'data', 'test-campaign-engine.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

const rule = (type: CampaignRuleInput['type'], config: unknown, severity: CampaignRuleInput['severity'] = 'BLOCK', id: string = type): CampaignRuleInput =>
  ({ id, type, config, severity, enabled: true });
const facts = (over: Partial<CampaignClipFacts> = {}): CampaignClipFacts => ({
  title: 'Clutch comeback in the final round', transcript: 'we pulled off the GTA heist with the whole crew',
  segments: [{ start: 4.2, end: 6, text: 'we pulled off the GTA heist' }, { start: 6, end: 9, text: 'with the whole crew' }],
  hashtags: ['#gaming'], durationSec: 30, width: 1080, height: 1920, addsLogos: false, ...over,
});

describe('Campaign rules evaluator', () => {
  it('matches whole words only and points at when they were said', () => {
    const result = evaluateCampaignRules([rule('REQUIRED_TOPIC', { terms: ['gta', 'cat'] })], facts());
    expect(result.status).toBe('PASSED');
    expect(result.checks[0]!.evidence).toEqual([{ text: 'gta', atSec: 4.2 }]);
    const noCat = evaluateCampaignRules([rule('REQUIRED_TOPIC', { terms: ['cat'] })], facts({ transcript: 'category', segments: [] }));
    expect(noCat.status).toBe('FAILED');
    expect(noCat.checks[0]!.explanation).toContain('Doesn\'t mention a required topic');
  });

  it('separates failures, items for a person to check, and exceptions', () => {
    const rules = [
      rule('BANNED_KEYWORD', { terms: ['heist'] }),
      rule('RESTRICTED_CONTENT', { terms: ['crew'] }, 'REVIEW'),
      rule('LOGO_REQUIRED', { logo: 'Acme' }),
      rule('DURATION_RANGE', { maxSec: 20 }),
    ];
    const result = evaluateCampaignRules(rules, facts());
    expect(result.status).toBe('FAILED');
    expect(result.checks.map((c) => c.outcome)).toEqual(['FAIL', 'REVIEW', 'REVIEW', 'FAIL']);
    expect(result.checks[0]!.explanation).toBe('Says "heist" at 0:04, which this campaign doesn\'t allow.');
    expect(result.score).toBe(100 - 30 - 10 - 10 - 40);

    const allowed = evaluateCampaignRules(rules, facts(), [
      { ruleId: 'BANNED_KEYWORD', reason: 'Approved by the brand' }, { ruleId: 'DURATION_RANGE', reason: 'Long cut agreed' },
    ]);
    expect(allowed.status).toBe('NEEDS_REVIEW');
    expect(allowed.checks[0]).toMatchObject({ outcome: 'PASS', exception: 'Approved by the brand' });
  });

  it('never passes rules that are set up wrong or cannot be checked automatically', () => {
    const broken = evaluateCampaignRules([rule('REQUIRED_KEYWORD', { terms: [] })], facts());
    expect(broken.status).toBe('NEEDS_REVIEW');
    expect(broken.checks[0]!.explanation).toContain('not set up correctly');
    expect(evaluateCampaignRules([rule('LOGO_FORBIDDEN', { scope: 'IN_FOOTAGE' })], facts()).status).toBe('NEEDS_REVIEW');
    expect(evaluateCampaignRules([rule('LOGO_FORBIDDEN', { scope: 'ADDED' })], facts()).status).toBe('PASSED');
  });

  it('checks hashtags, shape, repeats and clickbait', () => {
    const result = evaluateCampaignRules([
      rule('REQUIRED_HASHTAG', { hashtags: ['#Ad'] }),
      rule('PROHIBITED_HASHTAG', { hashtags: ['gaming'] }),
      rule('ASPECT_RATIO', { ratio: '9:16' }),
      rule('DUPLICATE_CONTENT', {}),
      rule('CLICKBAIT', {}),
    ], facts({ title: 'You won\'t believe what happened', duplicateOf: { clipId: 'c1', title: 'Earlier cut' } }));
    expect(result.checks.map((c) => [c.type, c.outcome])).toEqual([
      ['REQUIRED_HASHTAG', 'FAIL'], ['PROHIBITED_HASHTAG', 'FAIL'], ['ASPECT_RATIO', 'PASS'], ['DUPLICATE_CONTENT', 'FAIL'], ['CLICKBAIT', 'FAIL'],
    ]);
    expect(combineCampaignResults([{ status: 'PASSED', score: 90 }, { status: 'NEEDS_REVIEW', score: 70 }]))
      .toEqual({ status: 'NEEDS_REVIEW', score: 70 });
  });
});

describe('Campaign engine API', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let workspaceId: string;
  let creatorId: string;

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
      name: 'Cam Owner', email: 'cam@campaigns.test', password: 'Password123', workspaceName: 'Campaign Studio', termsAccepted: true,
    } });
    owner = { authorization: `Bearer ${reg.json().data.token}` };
    workspaceId = reg.json().data.workspace.id;
    const creator = await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: 'speedy', displayName: 'Speedy', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/speedy',
      requiredTopics: ['gta'], bannedKeywords: ['casino'],
    } });
    expect(creator.statusCode).toBe(201);
    creatorId = creator.json().data.id;
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  const ingest = (title: string, transcriptText: string) => app.inject({
    method: 'POST', url: '/api/v1/clips/ingest', headers: owner,
    payload: { creatorId, sourceUrl: 'https://www.twitch.tv/videos/123', title, startSec: 10, endSec: 40, transcriptText },
  });

  it('gives every creator a default campaign that holds the creator form rules', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/v1/campaigns', headers: owner });
    const campaigns = list.json().data as { id: string; isCreatorDefault: boolean; approvalPolicy: string; ruleCount: number }[];
    expect(campaigns).toHaveLength(1);
    expect(campaigns[0]).toMatchObject({ isCreatorDefault: true, approvalPolicy: 'AUTO_IF_PASSED', ruleCount: 4 });
    const detail = await app.inject({ method: 'GET', url: `/api/v1/campaigns/${campaigns[0]!.id}`, headers: owner });
    expect(detail.json().data.rules.map((r: { type: string }) => r.type).sort())
      .toEqual(['BANNED_KEYWORD', 'CLICKBAIT', 'LOGO_FORBIDDEN', 'REQUIRED_TOPIC']);
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/campaigns/${campaigns[0]!.id}`, headers: owner })).statusCode).toBe(409);
    const managed = detail.json().data.rules.find((r: { type: string }) => r.type === 'REQUIRED_TOPIC');
    const edit = await app.inject({ method: 'PATCH', url: `/api/v1/campaigns/${campaigns[0]!.id}/rules/${managed.id}`, headers: owner, payload: { enabled: false } });
    expect(edit.statusCode).toBe(409);
    expect(edit.json().error).toBe('Change this rule on the creator page.');
  });

  it('checks a clip that is ready at once before it is routed, and stores why', async () => {
    const pass = await ingest('Rooftop escape', 'the GTA crew escaped across the rooftops');
    expect(pass.statusCode).toBe(201);
    expect(pass.json().data.clip).toMatchObject({ campaignStatus: 'PASSED', compliancePassed: true, campaignAutoPublish: true });

    const fail = await ingest('Big win', 'we went to the casino and won big');
    expect(fail.json().data.clip).toMatchObject({ campaignStatus: 'FAILED', approvalStatus: 'DISQUALIFIED', compliancePassed: false });
    const compliance = await app.inject({ method: 'GET', url: `/api/v1/clips/${fail.json().data.clip.id}/compliance`, headers: owner });
    const checks = compliance.json().data.campaigns[0].checks as { type: string; outcome: string; explanation: string }[];
    expect(checks.find((c) => c.type === 'BANNED_KEYWORD')).toMatchObject({ outcome: 'FAIL' });
    expect(checks.find((c) => c.type === 'REQUIRED_TOPIC')!.explanation).toContain('"gta"');
  });

  it('lets an admin build a campaign whose rules need a person, and adds its hashtags to posts', async () => {
    const account = await app.inject({ method: 'POST', url: '/api/v1/social-accounts', headers: owner, payload: {
      platform: 'INSTAGRAM_REELS', accountName: 'Speedy Reels', accountHandle: '@speedy.reels', autoPublishApproved: false,
    } });
    expect(account.statusCode).toBe(201);
    const route = await app.inject({ method: 'POST', url: '/api/v1/routes', headers: owner,
      payload: { creatorId, socialAccountId: account.json().data.id, minComplianceScore: 0 } });
    expect(route.statusCode).toBe(201);

    const bad = await app.inject({ method: 'POST', url: '/api/v1/campaigns', headers: owner, payload: {
      name: 'Broken', rules: [{ type: 'DURATION_RANGE', config: { minSec: 50, maxSec: 10 } }],
    } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('Clip length: The shortest length must not be longer than the longest.');

    const created = await app.inject({ method: 'POST', url: '/api/v1/campaigns', headers: owner, payload: {
      name: 'Acme summer push', brand: 'Acme', status: 'ACTIVE', approvalPolicy: 'MANUAL', creatorIds: [creatorId],
      rules: [
        { type: 'REQUIRED_HASHTAG', config: { hashtags: ['#AcmePartner'] } },
        { type: 'LOGO_REQUIRED', config: { logo: 'Acme logo' } },
      ],
    } });
    expect(created.statusCode).toBe(201);
    const campaignId = created.json().data.id as string;

    const clip = await ingest('Rooftop escape two', 'another GTA rooftop escape with the crew');
    const data = clip.json().data;
    expect(data.clip).toMatchObject({ campaignStatus: 'NEEDS_REVIEW', approvalStatus: 'NEEDS_REVIEW', campaignAutoPublish: false });
    expect(data.routedPosts[0].captionText).toContain('#AcmePartner');

    // A person allows the logo rule for this clip: it passes, but MANUAL still keeps it from autopilot.
    const ruleId = (await app.inject({ method: 'GET', url: `/api/v1/campaigns/${campaignId}`, headers: owner }))
      .json().data.rules.find((r: { type: string }) => r.type === 'LOGO_REQUIRED').id as string;
    const exception = await app.inject({ method: 'POST', url: '/api/v1/compliance/exceptions', headers: owner, payload: {
      campaignId, ruleId, clipId: data.clip.id, reason: 'Logo checked by hand',
    } });
    expect(exception.statusCode).toBe(201);
    expect(await prisma.clipJob.findUniqueOrThrow({ where: { id: data.clip.id } }))
      .toMatchObject({ campaignStatus: 'PASSED', approvalStatus: 'AWAITING_APPROVAL', campaignAutoPublish: false });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { autoApproveAfterHours: 0 } });
    await prisma.clipJob.update({ where: { id: data.clip.id }, data: { outputMp4Path: 'clip.mp4' } });
    expect(await autoApproveClips(prisma, workspaceId)).not.toContain(data.clip.id);
    await prisma.workspace.update({ where: { id: workspaceId }, data: { autoApproveAfterHours: null } });

    const report = await app.inject({ method: 'GET', url: `/api/v1/campaigns/${campaignId}/report`, headers: owner });
    expect(report.json().data.totals).toMatchObject({ clips: 1, passed: 1 });
    const csv = await app.inject({ method: 'GET', url: `/api/v1/campaigns/${campaignId}/report?format=csv`, headers: owner });
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body).toContain('Rooftop escape two');
    // Has no dates, so it covers every clip of the creator; pause it so the next test sees only its own rules.
    await app.inject({ method: 'PATCH', url: `/api/v1/campaigns/${campaignId}`, headers: owner, payload: { status: 'PAUSED' } });
  });

  it('re-checks existing clips when a rule changes, and drops a paused campaign\'s verdict', async () => {
    const created = await app.inject({ method: 'POST', url: '/api/v1/campaigns', headers: owner, payload: {
      name: 'Short clips only', status: 'ACTIVE', approvalPolicy: 'AUTO_IF_PASSED', creatorIds: [creatorId],
    } });
    const campaignId = created.json().data.id as string;
    await runCampaignEngine(prisma);
    const rooftop = await prisma.clipJob.findFirstOrThrow({ where: { workspaceId, title: 'Rooftop escape' } });
    expect(rooftop.campaignStatus).toBe('PASSED');

    const added = await app.inject({ method: 'POST', url: `/api/v1/campaigns/${campaignId}/rules`, headers: owner,
      payload: { type: 'DURATION_RANGE', config: { maxSec: 15 } } });
    expect(added.statusCode).toBe(201);
    await runCampaignEngine(prisma);
    expect(await prisma.clipJob.findUniqueOrThrow({ where: { id: rooftop.id } }))
      .toMatchObject({ campaignStatus: 'FAILED', approvalStatus: 'DISQUALIFIED' });

    await app.inject({ method: 'PATCH', url: `/api/v1/campaigns/${campaignId}`, headers: owner, payload: { status: 'PAUSED' } });
    await runCampaignEngine(prisma);
    expect(await prisma.clipJob.findUniqueOrThrow({ where: { id: rooftop.id } }))
      .toMatchObject({ campaignStatus: 'PASSED', approvalStatus: 'AWAITING_APPROVAL' });
  });

  it('keeps campaigns inside their workspace and admin-only', async () => {
    const other = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Other Owner', email: 'other@campaigns.test', password: 'Password123', workspaceName: 'Other', termsAccepted: true,
    } });
    const otherHeaders = { authorization: `Bearer ${other.json().data.token}` };
    const mine = (await app.inject({ method: 'GET', url: '/api/v1/campaigns', headers: owner })).json().data[0].id as string;
    expect((await app.inject({ method: 'GET', url: `/api/v1/campaigns/${mine}`, headers: otherHeaders })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/v1/campaigns', headers: otherHeaders })).json().data).toEqual([]);
    const foreignCreator = await app.inject({ method: 'POST', url: '/api/v1/campaigns', headers: otherHeaders, payload: {
      name: 'Steal', creatorIds: [creatorId],
    } });
    expect(foreignCreator.statusCode).toBe(400);

    const key = await app.inject({ method: 'POST', url: '/api/v1/api-keys', headers: owner, payload: { name: 'Bot' } });
    const viaKey = await app.inject({ method: 'POST', url: '/api/v1/campaigns', headers: { 'x-api-key': key.json().data.rawKey }, payload: { name: 'By key' } });
    expect(viaKey.statusCode).toBe(403);
  });
});
