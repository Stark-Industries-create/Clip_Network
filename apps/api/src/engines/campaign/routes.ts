import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  CAMPAIGN_RULE_LABELS,
  CampaignRuleRequestSchema,
  CreateCampaignRequestSchema,
  CreateComplianceExceptionRequestSchema,
  DEFAULT_RULE_SEVERITY,
  evaluateCampaignRules,
  parseCampaignRuleConfig,
  PreviewCampaignRulesRequestSchema,
  SetCampaignCreatorsRequestSchema,
  UpdateCampaignRequestSchema,
  UpdateCampaignRuleRequestSchema,
  type CampaignRuleRequest,
  type CampaignRuleType,
  type ComplianceCheck,
  type RuleSeverity,
} from '@clip-network/shared';
import { requireAuth } from '../../auth.js';
import { emitEngineEvent } from '../events.js';
import { campaignReport, campaignReportCsv, evaluateClipCampaigns } from './service.js';

type Deps = {
  logAudit: (action: string, entityType: string, entityId: string, details: unknown, workspaceId?: string, userId?: string) => Promise<void>;
  /** Asks the campaign engine to run soon, so results appear without waiting for the next worker tick. */
  kickEngine: () => void;
};

/** Rule types the creator form manages inside a creator's default campaign. */
const CREATOR_FORM_TYPES = new Set(['REQUIRED_TOPIC', 'BANNED_KEYWORD', 'LOGO_FORBIDDEN', 'CLICKBAIT']);
const NOT_FOUND = 'That campaign no longer exists.';

const badRequest = (reply: FastifyReply, error: string, errorCode = 'INVALID_REQUEST') =>
  reply.status(400).send({ success: false, errorCode, error });

function serializeRule(rule: { id: string; type: string; configJson: string; severity: string; enabled: boolean; createdAt: Date }) {
  return {
    id: rule.id, type: rule.type, label: CAMPAIGN_RULE_LABELS[rule.type as CampaignRuleType] ?? rule.type,
    config: JSON.parse(rule.configJson) as Record<string, unknown>, severity: rule.severity, enabled: rule.enabled, createdAt: rule.createdAt,
  };
}

function serializeCampaign(campaign: Prisma.CampaignGetPayload<object>) {
  const { targetPlatformsJson, ...rest } = campaign;
  return { ...rest, targetPlatforms: JSON.parse(targetPlatformsJson) as string[], isCreatorDefault: Boolean(campaign.defaultForCreatorId) };
}

/** Validates rule requests; returns rows ready to store or the first readable error. */
function prepareRules(rules: CampaignRuleRequest[]):
  { ok: true; rows: { type: string; configJson: string; severity: string; enabled: boolean }[] } | { ok: false; error: string } {
  const rows: { type: string; configJson: string; severity: string; enabled: boolean }[] = [];
  for (const rule of rules) {
    const parsed = parseCampaignRuleConfig(rule.type, rule.config);
    if (!parsed.ok) return { ok: false, error: `${CAMPAIGN_RULE_LABELS[rule.type]}: ${parsed.error}` };
    rows.push({
      type: rule.type, configJson: JSON.stringify(parsed.config),
      severity: rule.severity ?? DEFAULT_RULE_SEVERITY[rule.type], enabled: rule.enabled,
    });
  }
  return { ok: true, rows };
}

export function registerCampaignRoutes(app: FastifyInstance, prisma: PrismaClient, deps: Deps) {
  async function changed(workspaceId: string, campaignId: string, bumpVersion = true) {
    if (bumpVersion) await prisma.campaign.update({ where: { id: campaignId }, data: { ruleSetVersion: { increment: 1 } } });
    await emitEngineEvent(prisma, { workspaceId, type: 'campaign.rules_changed', subjectId: campaignId });
    deps.kickEngine();
  }

  async function ownCreators(workspaceId: string, creatorIds: string[]) {
    const unique = [...new Set(creatorIds)];
    const found = await prisma.creatorAccount.count({ where: { workspaceId, id: { in: unique }, removedAt: null } });
    return found === unique.length ? unique : null;
  }

  app.get('/api/v1/campaigns', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const campaigns = await prisma.campaign.findMany({
      where: { workspaceId: ctx.workspaceId },
      include: { _count: { select: { creators: true, rules: true } }, creators: { select: { creator: { select: { id: true, displayName: true } } } } },
      orderBy: [{ defaultForCreatorId: 'asc' }, { createdAt: 'desc' }],
    });
    const counts = await prisma.complianceResult.groupBy({
      by: ['campaignId', 'status'], where: { workspaceId: ctx.workspaceId }, _count: { _all: true },
    });
    return {
      success: true,
      data: campaigns.map(({ _count, creators, ...campaign }) => {
        const mine = counts.filter((c) => c.campaignId === campaign.id);
        const of = (status: string) => mine.find((c) => c.status === status)?._count._all ?? 0;
        return {
          ...serializeCampaign(campaign), creatorCount: _count.creators, ruleCount: _count.rules,
          creators: creators.map((c) => c.creator),
          results: { passed: of('PASSED'), needsReview: of('NEEDS_REVIEW'), failed: of('FAILED') },
        };
      }),
    };
  });

  app.post('/api/v1/campaigns', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const parsed = CreateCampaignRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const d = parsed.data;
    const rules = prepareRules(d.rules);
    if (!rules.ok) return badRequest(reply, rules.error, 'INVALID_RULE');
    const creatorIds = await ownCreators(ctx.workspaceId, d.creatorIds);
    if (!creatorIds) return badRequest(reply, 'One of the selected creators is not in this workspace.', 'UNKNOWN_CREATOR');
    const campaign = await prisma.campaign.create({
      data: {
        workspaceId: ctx.workspaceId, name: d.name, description: d.description, brand: d.brand, objective: d.objective,
        status: d.status, startsAt: d.startsAt ? new Date(d.startsAt) : null, endsAt: d.endsAt ? new Date(d.endsAt) : null,
        targetPlatformsJson: JSON.stringify(d.targetPlatforms), approvalPolicy: d.approvalPolicy,
        maxPostsPerDay: d.maxPostsPerDay ?? null, visualGuidelines: d.visualGuidelines, captionGuidelines: d.captionGuidelines,
        creators: { create: creatorIds.map((creatorId) => ({ creatorId })) },
        rules: { create: rules.rows },
      },
    });
    await deps.logAudit('CAMPAIGN_CREATED', 'Campaign', campaign.id, { name: campaign.name, rules: rules.rows.length, creators: creatorIds.length }, ctx.workspaceId, ctx.userId);
    if (campaign.status === 'ACTIVE') await changed(ctx.workspaceId, campaign.id, false);
    return reply.status(201).send({ success: true, data: serializeCampaign(campaign) });
  });

  app.get('/api/v1/campaigns/:id', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const campaign = await prisma.campaign.findFirst({
      where: { id, workspaceId: ctx.workspaceId },
      include: {
        rules: { orderBy: { createdAt: 'asc' } },
        creators: { include: { creator: { select: { id: true, displayName: true, handle: true, platform: true, avatarUrl: true } } } },
        exceptions: { orderBy: { createdAt: 'desc' }, take: 100 },
      },
    });
    if (!campaign) return reply.status(404).send({ success: false, error: NOT_FOUND });
    const { rules, creators, exceptions, ...rest } = campaign;
    return {
      success: true,
      data: {
        ...serializeCampaign(rest), rules: rules.map((rule) => ({ ...serializeRule(rule), managedByCreator: Boolean(campaign.defaultForCreatorId) && CREATOR_FORM_TYPES.has(rule.type) })),
        creators: creators.map((c) => c.creator), exceptions,
      },
    };
  });

  app.patch('/api/v1/campaigns/:id', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const parsed = UpdateCampaignRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const campaign = await prisma.campaign.findFirst({ where: { id, workspaceId: ctx.workspaceId } });
    if (!campaign) return reply.status(404).send({ success: false, error: NOT_FOUND });
    const d = parsed.data;
    const startsAt = d.startsAt === undefined ? campaign.startsAt : d.startsAt ? new Date(d.startsAt) : null;
    const endsAt = d.endsAt === undefined ? campaign.endsAt : d.endsAt ? new Date(d.endsAt) : null;
    if (startsAt && endsAt && startsAt > endsAt) return badRequest(reply, 'The end date must be after the start date.');
    const updated = await prisma.campaign.update({
      where: { id },
      data: {
        ...(d.name !== undefined ? { name: d.name } : {}), ...(d.description !== undefined ? { description: d.description } : {}),
        ...(d.brand !== undefined ? { brand: d.brand } : {}), ...(d.objective !== undefined ? { objective: d.objective } : {}),
        ...(d.status !== undefined ? { status: d.status } : {}), startsAt, endsAt,
        ...(d.targetPlatforms !== undefined ? { targetPlatformsJson: JSON.stringify(d.targetPlatforms) } : {}),
        ...(d.approvalPolicy !== undefined ? { approvalPolicy: d.approvalPolicy } : {}),
        ...(d.maxPostsPerDay !== undefined ? { maxPostsPerDay: d.maxPostsPerDay } : {}),
        ...(d.visualGuidelines !== undefined ? { visualGuidelines: d.visualGuidelines } : {}),
        ...(d.captionGuidelines !== undefined ? { captionGuidelines: d.captionGuidelines } : {}),
      },
    });
    await deps.logAudit('CAMPAIGN_UPDATED', 'Campaign', id, d, ctx.workspaceId, ctx.userId);
    // Status, dates and approval policy decide which clips the campaign covers and how they may post.
    const scopeChanged = (d.status !== undefined && d.status !== campaign.status)
      || startsAt?.getTime() !== campaign.startsAt?.getTime() || endsAt?.getTime() !== campaign.endsAt?.getTime()
      || (d.approvalPolicy !== undefined && d.approvalPolicy !== campaign.approvalPolicy);
    if (scopeChanged) await changed(ctx.workspaceId, id);
    return { success: true, data: serializeCampaign(updated) };
  });

  app.delete('/api/v1/campaigns/:id', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const campaign = await prisma.campaign.findFirst({ where: { id, workspaceId: ctx.workspaceId } });
    if (!campaign) return reply.status(404).send({ success: false, error: NOT_FOUND });
    if (campaign.defaultForCreatorId) {
      return reply.status(409).send({ success: false, errorCode: 'CREATOR_DEFAULT_CAMPAIGN',
        error: 'This campaign holds the creator\'s own rules and can\'t be deleted. Pause it instead, or remove the creator.' });
    }
    const affected = await prisma.complianceResult.findMany({ where: { campaignId: id }, select: { clipId: true } });
    await prisma.campaign.delete({ where: { id } });
    // The clips it covered get a fresh verdict without it.
    for (const { clipId } of affected) await emitEngineEvent(prisma, { workspaceId: ctx.workspaceId, type: 'clip.ready', subjectId: clipId });
    deps.kickEngine();
    await deps.logAudit('CAMPAIGN_DELETED', 'Campaign', id, { name: campaign.name }, ctx.workspaceId, ctx.userId);
    return { success: true };
  });

  app.put('/api/v1/campaigns/:id/creators', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const parsed = SetCampaignCreatorsRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const campaign = await prisma.campaign.findFirst({ where: { id, workspaceId: ctx.workspaceId } });
    if (!campaign) return reply.status(404).send({ success: false, error: NOT_FOUND });
    if (campaign.defaultForCreatorId) {
      return reply.status(409).send({ success: false, errorCode: 'CREATOR_DEFAULT_CAMPAIGN', error: 'This campaign always covers its own creator.' });
    }
    const creatorIds = await ownCreators(ctx.workspaceId, parsed.data.creatorIds);
    if (!creatorIds) return badRequest(reply, 'One of the selected creators is not in this workspace.', 'UNKNOWN_CREATOR');
    await prisma.$transaction([
      prisma.campaignCreator.deleteMany({ where: { campaignId: id } }),
      prisma.campaignCreator.createMany({ data: creatorIds.map((creatorId) => ({ campaignId: id, creatorId })) }),
    ]);
    await deps.logAudit('CAMPAIGN_CREATORS_SET', 'Campaign', id, { creatorIds }, ctx.workspaceId, ctx.userId);
    await changed(ctx.workspaceId, id);
    return { success: true, data: { creatorIds } };
  });

  app.post('/api/v1/campaigns/:id/rules', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const parsed = CampaignRuleRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const campaign = await prisma.campaign.findFirst({ where: { id, workspaceId: ctx.workspaceId }, include: { _count: { select: { rules: true } } } });
    if (!campaign) return reply.status(404).send({ success: false, error: NOT_FOUND });
    if (campaign.defaultForCreatorId && CREATOR_FORM_TYPES.has(parsed.data.type)) {
      return reply.status(409).send({ success: false, errorCode: 'MANAGED_BY_CREATOR', error: 'Change this rule on the creator page.' });
    }
    if (campaign._count.rules >= 50) return badRequest(reply, 'A campaign can have up to 50 rules.', 'TOO_MANY_RULES');
    const prepared = prepareRules([parsed.data]);
    if (!prepared.ok) return badRequest(reply, prepared.error, 'INVALID_RULE');
    const rule = await prisma.campaignRule.create({ data: { campaignId: id, ...prepared.rows[0]! } });
    await deps.logAudit('CAMPAIGN_RULE_ADDED', 'CampaignRule', rule.id, { campaignId: id, type: rule.type }, ctx.workspaceId, ctx.userId);
    await changed(ctx.workspaceId, id);
    return reply.status(201).send({ success: true, data: serializeRule(rule) });
  });

  app.patch('/api/v1/campaigns/:id/rules/:ruleId', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const { id, ruleId } = request.params as { id: string; ruleId: string };
    const parsed = UpdateCampaignRuleRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const rule = await prisma.campaignRule.findFirst({ where: { id: ruleId, campaignId: id, campaign: { workspaceId: ctx.workspaceId } }, include: { campaign: true } });
    if (!rule) return reply.status(404).send({ success: false, error: 'That rule no longer exists.' });
    if (rule.campaign.defaultForCreatorId && CREATOR_FORM_TYPES.has(rule.type)) {
      return reply.status(409).send({ success: false, errorCode: 'MANAGED_BY_CREATOR', error: 'Change this rule on the creator page.' });
    }
    let configJson: string | undefined;
    if (parsed.data.config !== undefined) {
      const config = parseCampaignRuleConfig(rule.type as CampaignRuleType, parsed.data.config);
      if (!config.ok) return badRequest(reply, `${CAMPAIGN_RULE_LABELS[rule.type as CampaignRuleType]}: ${config.error}`, 'INVALID_RULE');
      configJson = JSON.stringify(config.config);
    }
    const updated = await prisma.campaignRule.update({
      where: { id: ruleId },
      data: {
        ...(configJson !== undefined ? { configJson } : {}),
        ...(parsed.data.severity !== undefined ? { severity: parsed.data.severity } : {}),
        ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}),
      },
    });
    await deps.logAudit('CAMPAIGN_RULE_UPDATED', 'CampaignRule', ruleId, parsed.data, ctx.workspaceId, ctx.userId);
    await changed(ctx.workspaceId, id);
    return { success: true, data: serializeRule(updated) };
  });

  app.delete('/api/v1/campaigns/:id/rules/:ruleId', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const { id, ruleId } = request.params as { id: string; ruleId: string };
    const rule = await prisma.campaignRule.findFirst({ where: { id: ruleId, campaignId: id, campaign: { workspaceId: ctx.workspaceId } }, include: { campaign: true } });
    if (!rule) return reply.status(404).send({ success: false, error: 'That rule no longer exists.' });
    if (rule.campaign.defaultForCreatorId && CREATOR_FORM_TYPES.has(rule.type)) {
      return reply.status(409).send({ success: false, errorCode: 'MANAGED_BY_CREATOR', error: 'Change this rule on the creator page.' });
    }
    await prisma.campaignRule.delete({ where: { id: ruleId } });
    await deps.logAudit('CAMPAIGN_RULE_DELETED', 'CampaignRule', ruleId, { campaignId: id, type: rule.type }, ctx.workspaceId, ctx.userId);
    await changed(ctx.workspaceId, id);
    return { success: true };
  });

  app.post('/api/v1/campaigns/:id/evaluate', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const campaign = await prisma.campaign.findFirst({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true } });
    if (!campaign) return reply.status(404).send({ success: false, error: NOT_FOUND });
    await changed(ctx.workspaceId, id, false);
    return reply.status(202).send({ success: true, data: { queued: true } });
  });

  app.get('/api/v1/campaigns/:id/report', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const query = request.query as { from?: string; to?: string; format?: string };
    const campaign = await prisma.campaign.findFirst({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, name: true } });
    if (!campaign) return reply.status(404).send({ success: false, error: NOT_FOUND });
    const date = (value?: string) => {
      if (!value) return undefined;
      const parsed = new Date(value);
      return Number.isNaN(parsed.getTime()) ? null : parsed;
    };
    const from = date(query.from);
    const to = date(query.to);
    if (from === null || to === null) return badRequest(reply, 'Use dates like 2026-11-01.');
    const report = await campaignReport(prisma, ctx.workspaceId, id, from, to);
    if (query.format === 'csv') {
      const filename = `${campaign.name.replace(/[^\w.-]+/g, '-').slice(0, 60) || 'campaign'}-report.csv`;
      return reply.header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="${filename}"`)
        .send(`﻿${campaignReportCsv(report)}`);
    }
    return { success: true, data: report };
  });

  /** Tries rules on sample text without saving anything (the rule builder's "Test" panel). */
  app.post('/api/v1/campaigns/preview', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const parsed = PreviewCampaignRulesRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const d = parsed.data;
    const evaluation = evaluateCampaignRules(
      d.rules.map((rule, index) => ({
        id: `rule-${index + 1}`, type: rule.type, config: rule.config,
        severity: (rule.severity ?? DEFAULT_RULE_SEVERITY[rule.type]) as RuleSeverity, enabled: rule.enabled,
      })),
      { title: d.title, transcript: d.transcript, hashtags: d.hashtags, durationSec: d.durationSec, addsLogos: false, width: 1080, height: 1920 },
    );
    return { success: true, data: evaluation };
  });

  app.get('/api/v1/clips/:clipId/compliance', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const clip = await prisma.clipJob.findFirst({
      where: { id: clipId, workspaceId: ctx.workspaceId },
      select: { id: true, campaignStatus: true, campaignEvaluatedAt: true, campaignAutoPublish: true, complianceScore: true },
    });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    const results = await prisma.complianceResult.findMany({
      where: { clipId, workspaceId: ctx.workspaceId },
      include: { campaign: { select: { id: true, name: true, approvalPolicy: true, defaultForCreatorId: true } } },
      orderBy: { evaluatedAt: 'desc' },
    });
    return {
      success: true,
      data: {
        status: clip.campaignStatus, evaluatedAt: clip.campaignEvaluatedAt, score: clip.complianceScore, autoPublish: clip.campaignAutoPublish,
        campaigns: results.map((r) => ({
          campaignId: r.campaign.id, name: r.campaign.name, approvalPolicy: r.campaign.approvalPolicy,
          isCreatorDefault: Boolean(r.campaign.defaultForCreatorId), status: r.status, score: r.score, evaluatedAt: r.evaluatedAt,
          checks: JSON.parse(r.checksJson) as ComplianceCheck[],
        })),
      },
    };
  });

  app.post('/api/v1/compliance/exceptions', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const parsed = CreateComplianceExceptionRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const d = parsed.data;
    const campaign = await prisma.campaign.findFirst({ where: { id: d.campaignId, workspaceId: ctx.workspaceId }, select: { id: true } });
    if (!campaign) return reply.status(404).send({ success: false, error: NOT_FOUND });
    if (d.ruleId && !await prisma.campaignRule.findFirst({ where: { id: d.ruleId, campaignId: d.campaignId }, select: { id: true } })) {
      return reply.status(404).send({ success: false, error: 'That rule no longer exists.' });
    }
    if (d.clipId && !await prisma.clipJob.findFirst({ where: { id: d.clipId, workspaceId: ctx.workspaceId }, select: { id: true } })) {
      return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    }
    const exception = await prisma.complianceException.create({
      data: {
        workspaceId: ctx.workspaceId, campaignId: d.campaignId, ruleId: d.ruleId, clipId: d.clipId, reason: d.reason,
        grantedById: ctx.userId ?? 'api-key', expiresAt: d.expiresAt ? new Date(d.expiresAt) : null,
      },
    });
    await deps.logAudit('COMPLIANCE_EXCEPTION_GRANTED', 'ComplianceException', exception.id,
      { campaignId: d.campaignId, ruleId: d.ruleId, clipId: d.clipId, reason: d.reason }, ctx.workspaceId, ctx.userId);
    if (d.clipId) await evaluateClipCampaigns(prisma, d.clipId);
    else await changed(ctx.workspaceId, d.campaignId, false);
    return reply.status(201).send({ success: true, data: exception });
  });

  app.delete('/api/v1/compliance/exceptions/:id', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const exception = await prisma.complianceException.findFirst({ where: { id, workspaceId: ctx.workspaceId } });
    if (!exception) return reply.status(404).send({ success: false, error: 'That exception no longer exists.' });
    await prisma.complianceException.delete({ where: { id } });
    await deps.logAudit('COMPLIANCE_EXCEPTION_REVOKED', 'ComplianceException', id,
      { campaignId: exception.campaignId, ruleId: exception.ruleId, clipId: exception.clipId }, ctx.workspaceId, ctx.userId);
    if (exception.clipId) await evaluateClipCampaigns(prisma, exception.clipId);
    else await changed(ctx.workspaceId, exception.campaignId, false);
    return { success: true };
  });
}
