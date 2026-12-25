import type { Prisma, PrismaClient } from '@prisma/client';
import {
  CAMPAIGN_RULE_LABELS,
  combineCampaignResults,
  evaluateCampaignRules,
  frameSizeOf,
  type CampaignRuleType,
  type ComplianceCheck,
  type ComplianceStatus,
  type RuleSeverity,
} from '@clip-network/shared';
import { claimEngineEvents, completeEngineEvent, emitEngineEvent, failEngineEvent } from '../events.js';

/**
 * Campaign Intelligence Engine (docs/ARCHITECTURE.md §1.2). It decides, for every rendered clip, whether
 * it meets the rules of each active campaign its creator belongs to, and records why. It never renders
 * and never publishes: it writes ComplianceResult rows and the clip's combined verdict, which the
 * distribution side reads before approving or posting.
 */

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * The clip itself carries no added logo or watermark. Only the standard-quality copy on Free does (services/hd-clips.ts);
 * publishing never sends that copy where a rule forbids it (allowsWatermark).
 */
const RENDERER_ADDS_LOGOS = false;
/** Posts this engine blocked carry this message, so it only ever unblocks its own. */
export const CAMPAIGN_BLOCK_MESSAGE = 'This clip doesn\'t meet its campaign rules. Open the clip to see why.';

/**
 * Whether a clip of this creator may go out with our mark on it: no campaign they are in forbids added logos. The
 * creator's own default campaign does not count, because its rule is on for every creator without anyone choosing it;
 * the post dialog says the clip will carry the mark.
 */
export async function allowsWatermark(prisma: Db, creatorId: string) {
  const rules = await prisma.campaignRule.findMany({
    where: { type: 'LOGO_FORBIDDEN', enabled: true, campaign: { status: 'ACTIVE', defaultForCreatorId: null, creators: { some: { creatorId } } } }, select: { configJson: true },
  });
  return !rules.some((rule) => (JSON.parse(rule.configJson) as { scope?: string }).scope !== 'IN_FOOTAGE');
}

// ---- Default campaign per creator ---------------------------------------------------------------

/** Rule types the creator form owns inside the creator's default campaign. Others are left alone. */
const CREATOR_FORM_RULE_TYPES: CampaignRuleType[] = ['REQUIRED_TOPIC', 'BANNED_KEYWORD', 'LOGO_FORBIDDEN', 'CLICKBAIT'];

interface CreatorRuleFields {
  id: string;
  workspaceId: string;
  displayName: string;
  requiredTopicsJson: string;
  bannedKeywordsJson: string;
  disallowLogos: boolean;
}

function creatorFormRules(creator: CreatorRuleFields) {
  const topics = (JSON.parse(creator.requiredTopicsJson) as string[]).map((t) => t.trim()).filter(Boolean);
  const banned = (JSON.parse(creator.bannedKeywordsJson) as string[]).map((t) => t.trim()).filter(Boolean);
  const rules: { type: CampaignRuleType; config: Record<string, unknown>; severity: RuleSeverity }[] = [];
  if (topics.length) rules.push({ type: 'REQUIRED_TOPIC', config: { terms: topics, match: 'ANY' }, severity: 'BLOCK' });
  if (banned.length) rules.push({ type: 'BANNED_KEYWORD', config: { terms: banned }, severity: 'BLOCK' });
  if (creator.disallowLogos) rules.push({ type: 'LOGO_FORBIDDEN', config: { scope: 'ADDED' }, severity: 'BLOCK' });
  // The checks that applied to every clip before campaigns existed.
  rules.push({ type: 'CLICKBAIT', config: {}, severity: 'BLOCK' });
  return rules;
}

const signature = (rules: { type: string; configJson: string; severity: string }[]) =>
  rules.map((r) => `${r.type}|${r.configJson}|${r.severity}`).sort().join('\n');

/**
 * Keeps a creator's default campaign in step with the rules set on the creator form. Existing creators
 * keep exactly the behaviour they had: the default campaign is active, has no dates, and allows posting
 * without a person when it passes (the workspace and account switches still decide that).
 */
export async function syncCreatorDefaultCampaign(prisma: PrismaClient, creator: CreatorRuleFields, emit = true) {
  const desired = creatorFormRules(creator).map((r) => ({ ...r, configJson: JSON.stringify(r.config) }));
  const existing = await prisma.campaign.findUnique({
    where: { defaultForCreatorId: creator.id }, include: { rules: true },
  });
  if (!existing) {
    const campaign = await prisma.campaign.create({
      data: {
        workspaceId: creator.workspaceId,
        name: `${creator.displayName}: creator rules`,
        description: 'Rules set on the creator. Edit them here or on the creator page.',
        status: 'ACTIVE', approvalPolicy: 'AUTO_IF_PASSED', defaultForCreatorId: creator.id,
        creators: { create: { creatorId: creator.id } },
        rules: { create: desired.map(({ type, configJson, severity }) => ({ type, configJson, severity })) },
      },
    });
    if (emit) await emitEngineEvent(prisma, { workspaceId: creator.workspaceId, type: 'campaign.rules_changed', subjectId: campaign.id });
    return campaign.id;
  }
  const owned = existing.rules.filter((r) => CREATOR_FORM_RULE_TYPES.includes(r.type as CampaignRuleType));
  if (signature(owned) === signature(desired)) return existing.id;
  await prisma.$transaction([
    prisma.campaignRule.deleteMany({ where: { id: { in: owned.map((r) => r.id) } } }),
    prisma.campaignRule.createMany({
      data: desired.map(({ type, configJson, severity }) => ({ campaignId: existing.id, type, configJson, severity })),
    }),
    prisma.campaign.update({ where: { id: existing.id }, data: { ruleSetVersion: { increment: 1 } } }),
  ]);
  if (emit) await emitEngineEvent(prisma, { workspaceId: creator.workspaceId, type: 'campaign.rules_changed', subjectId: existing.id });
  return existing.id;
}

/** Creates the default campaign for every creator that has none (creators made before campaigns existed). */
export async function ensureDefaultCampaigns(prisma: PrismaClient) {
  const covered = await prisma.campaign.findMany({ where: { defaultForCreatorId: { not: null } }, select: { defaultForCreatorId: true } });
  const creators = await prisma.creatorAccount.findMany({
    where: { id: { notIn: covered.map((c) => c.defaultForCreatorId!) }, removedAt: null },
    select: { id: true, workspaceId: true, displayName: true, requiredTopicsJson: true, bannedKeywordsJson: true, disallowLogos: true },
  });
  // Their clips already carry the verdict from these same rules (migration backfill), so no re-check.
  for (const creator of creators) await syncCreatorDefaultCampaign(prisma, creator, false);
  return creators.length;
}

// ---- Evaluation ---------------------------------------------------------------------------------

/** Caption lines with clip-relative times from the clip's ASS script, for "said at 0:12" evidence. */
export function parseAssSegments(assScript: string) {
  const toSec = (stamp: string) => {
    const [h, m, s] = stamp.split(':');
    return Number(h) * 3600 + Number(m) * 60 + Number(s);
  };
  const segments: { start: number; end: number; text: string }[] = [];
  for (const line of assScript.split(/\r?\n/)) {
    if (!line.startsWith('Dialogue:')) continue;
    const parts = line.slice('Dialogue:'.length).split(',');
    if (parts.length < 10) continue;
    const text = parts.slice(9).join(',').replace(/\{[^}]*\}/g, '').replace(/\\N/gi, ' ').trim();
    const start = toSec(parts[1]!.trim());
    const end = toSec(parts[2]!.trim());
    if (text && Number.isFinite(start)) segments.push({ start, end, text });
  }
  return segments;
}

const normalizeTag = (tag: string) => (tag.startsWith('#') ? tag : `#${tag.replace(/\s+/g, '')}`);

function activeAt(at: Date): Prisma.CampaignWhereInput {
  return {
    status: 'ACTIVE',
    AND: [
      { OR: [{ startsAt: null }, { startsAt: { lte: at } }] },
      { OR: [{ endsAt: null }, { endsAt: { gte: at } }] },
    ],
  };
}

/** Hashtags each campaign makes the distribution side add to every post of the creator's clips. */
export async function campaignHashtagsForClip(db: Db, workspaceId: string, creatorId: string, at: Date) {
  const rules = await db.campaignRule.findMany({
    where: {
      type: 'REQUIRED_HASHTAG', enabled: true,
      campaign: { workspaceId, ...activeAt(at), creators: { some: { creatorId } } },
    },
    select: { configJson: true },
  });
  return [...new Set(rules.flatMap((r) => ((JSON.parse(r.configJson) as { hashtags?: string[] }).hashtags ?? []).map(normalizeTag)))];
}

async function findDuplicate(
  db: Db,
  clip: { id: string; workspaceId: string; createdAt: Date; sourceVideoId: string | null; startSec: number; endSec: number; transcript: string },
  creatorIds: string[],
) {
  const base = {
    workspaceId: clip.workspaceId, id: { not: clip.id }, creatorId: { in: creatorIds },
    executionStatus: 'COMPLETED', approvalStatus: { not: 'REJECTED' }, createdAt: { lt: clip.createdAt },
  } satisfies Prisma.ClipJobWhereInput;
  if (clip.sourceVideoId) {
    const siblings = await db.clipJob.findMany({
      where: { ...base, sourceVideoId: clip.sourceVideoId }, select: { id: true, title: true, startSec: true, endSec: true }, take: 100,
    });
    const own = Math.max(0.1, clip.endSec - clip.startSec);
    const hit = siblings.find((other) => {
      const overlap = Math.min(clip.endSec, other.endSec) - Math.max(clip.startSec, other.startSec);
      return overlap > 0 && overlap / Math.min(own, Math.max(0.1, other.endSec - other.startSec)) > 0.5;
    });
    if (hit) return { clipId: hit.id, title: hit.title };
  }
  if (clip.transcript.trim().length >= 40) {
    const same = await db.clipJob.findFirst({ where: { ...base, transcript: clip.transcript }, select: { id: true, title: true } });
    if (same) return { clipId: same.id, title: same.title };
  }
  return null;
}

/** The legacy report shape the web app already reads, built from the campaign checks. */
function legacyReport(status: ComplianceStatus, score: number, perCampaign: { id: string; name: string; status: ComplianceStatus; score: number; checks: ComplianceCheck[] }[]) {
  const failing = perCampaign.flatMap((c) => c.checks.filter((check) => check.outcome === 'FAIL' || check.outcome === 'REVIEW'));
  const disqualifiers = perCampaign.flatMap((c) => c.checks.filter((check) => check.outcome === 'FAIL')).flatMap((check) => {
    if (check.type === 'REQUIRED_TOPIC') return ['MISSING_REQUIRED_TOPIC'];
    if (check.type === 'BANNED_KEYWORD') return (check.evidence ?? []).map((e) => `BANNED_KEYWORD:${e.text}`);
    if (check.type === 'CLICKBAIT') return ['LOW_VALUE_CLICKBAIT'];
    if (check.type === 'LOGO_FORBIDDEN') return ['LOGO_DETECTED'];
    return [check.type];
  });
  return {
    passed: status !== 'FAILED',
    score,
    matchedTopics: perCampaign.flatMap((c) => c.checks.filter((check) => check.type === 'REQUIRED_TOPIC' && check.outcome === 'PASS')
      .flatMap((check) => (check.evidence ?? []).map((e) => e.text))),
    disqualifiersTriggered: [...new Set(disqualifiers)],
    reasons: [...new Set(failing.map((check) => check.explanation))],
    campaignStatus: status,
    campaigns: perCampaign.map(({ id, name, status: s, score: sc }) => ({ id, name, status: s, score: sc })),
  };
}

/**
 * Evaluates a rendered clip against every campaign that applies to it, stores one result per campaign
 * and updates the clip's combined verdict. A person's decision (approved or rejected) is never changed;
 * other review states follow the verdict. Returns null when the clip is not ready to evaluate.
 */
export async function evaluateClipCampaigns(prisma: PrismaClient, clipId: string, now = new Date()) {
  const clip = await prisma.clipJob.findUnique({
    where: { id: clipId },
    include: { creator: { select: { tagsJson: true, routes: { where: { enabled: true }, select: { hashtagsJson: true } } } } },
  });
  if (!clip || clip.executionStatus !== 'COMPLETED') return null;

  const campaigns = await prisma.campaign.findMany({
    where: { workspaceId: clip.workspaceId, ...activeAt(clip.createdAt), creators: { some: { creatorId: clip.creatorId } } },
    include: {
      rules: { orderBy: { createdAt: 'asc' } },
      creators: { select: { creatorId: true } },
      exceptions: {
        where: { OR: [{ clipId: null }, { clipId: clip.id }], AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }] },
      },
    },
  });

  const segments = parseAssSegments(clip.assScript);
  const baseTags = [
    ...JSON.parse(clip.creator.tagsJson) as string[],
    ...clip.creator.routes.flatMap((route) => JSON.parse(route.hashtagsJson) as string[]),
  ].map(normalizeTag);

  const perCampaign: { id: string; name: string; approvalPolicy: string; status: ComplianceStatus; score: number; checks: ComplianceCheck[] }[] = [];
  for (const campaign of campaigns) {
    const required = campaign.rules.filter((r) => r.type === 'REQUIRED_HASHTAG' && r.enabled)
      .flatMap((r) => ((JSON.parse(r.configJson) as { hashtags?: string[] }).hashtags ?? []).map(normalizeTag));
    const evaluation = evaluateCampaignRules(
      campaign.rules.map((r) => ({
        id: r.id, type: r.type as CampaignRuleType, config: JSON.parse(r.configJson), severity: r.severity as RuleSeverity, enabled: r.enabled,
      })),
      {
        title: clip.title, transcript: clip.transcript, segments, hashtags: [...new Set([...baseTags, ...required])],
        durationSec: clip.durationSec, addsLogos: RENDERER_ADDS_LOGOS,
        footageLogos: clip.detectedLogosJson ? JSON.parse(clip.detectedLogosJson) as { name: string; atSec: number }[] : null,
        // Every completed render is checked to be exactly its format's size before it is stored (render-clip.ts).
        ...(clip.outputMp4Path ? frameSizeOf(clip.outputFormat) : {}),
        duplicateOf: campaign.rules.some((r) => r.type === 'DUPLICATE_CONTENT' && r.enabled)
          ? await findDuplicate(prisma, clip, campaign.creators.map((c) => c.creatorId)) : null,
      },
      campaign.exceptions.map((e) => ({ ruleId: e.ruleId, reason: e.reason })),
    );
    await prisma.complianceResult.upsert({
      where: { clipId_campaignId: { clipId: clip.id, campaignId: campaign.id } },
      create: {
        workspaceId: clip.workspaceId, clipId: clip.id, campaignId: campaign.id, status: evaluation.status,
        score: evaluation.score, ruleSetVersion: campaign.ruleSetVersion, clipVersion: clip.currentVersion,
        checksJson: JSON.stringify(evaluation.checks), evaluatedAt: now,
      },
      update: {
        status: evaluation.status, score: evaluation.score, ruleSetVersion: campaign.ruleSetVersion, clipVersion: clip.currentVersion,
        checksJson: JSON.stringify(evaluation.checks), evaluatedAt: now,
      },
    });
    perCampaign.push({ id: campaign.id, name: campaign.name, approvalPolicy: campaign.approvalPolicy, ...evaluation });
  }
  // A campaign that no longer applies (creator removed, campaign paused or ended) leaves no stale verdict.
  await prisma.complianceResult.deleteMany({ where: { clipId: clip.id, campaignId: { notIn: perCampaign.map((c) => c.id) } } });

  const combined = combineCampaignResults(perCampaign);
  const autoPublish = combined.status === 'PASSED' && perCampaign.every((c) => c.approvalPolicy === 'AUTO_IF_PASSED');
  // DRAFT is a reviewer's request for changes: it stays until an editor makes a new version.
  const humanDecided = clip.approvalStatus === 'APPROVED' || clip.approvalStatus === 'REJECTED' || clip.approvalStatus === 'DRAFT';
  // "Clip & post": a person approved this clip before it was made (render-clip.ts keeps approvedAt). Its first check
  // turns that into a real approval when everything passed; otherwise a person has to look at it.
  const approvedAhead = clip.approvalStatus === 'AWAITING_APPROVAL' && clip.approvedAt !== null && clip.campaignEvaluatedAt === null;
  const approvalStatus = humanDecided ? clip.approvalStatus
    : combined.status === 'FAILED' ? 'DISQUALIFIED'
      : combined.status === 'NEEDS_REVIEW' || clip.qualityIssue ? 'NEEDS_REVIEW'
        : approvedAhead ? 'APPROVED' : 'AWAITING_APPROVAL';

  await prisma.$transaction(async (tx) => {
    // Guarded on the review state read above: a decision made meanwhile wins.
    const updated = await tx.clipJob.updateMany({
      where: { id: clip.id, approvalStatus: clip.approvalStatus },
      data: {
        campaignStatus: combined.status, campaignEvaluatedAt: now, campaignAutoPublish: autoPublish,
        compliancePassed: combined.status !== 'FAILED', complianceScore: combined.score,
        complianceReportJson: JSON.stringify(legacyReport(combined.status, combined.score, perCampaign)),
        approvalStatus, ...(approvedAhead && approvalStatus !== 'APPROVED' ? { approvedAt: null } : {}),
      },
    });
    if (!updated.count) return;
    if (approvedAhead && approvalStatus !== 'APPROVED') {
      // Its posts wait for that person, at the times that were picked.
      await tx.publishPost.updateMany({
        where: { clipJobId: clip.id, status: 'SCHEDULED', externalPostId: null }, data: { status: 'AWAITING_APPROVAL' },
      });
    }
    if (combined.status === 'FAILED') {
      await tx.publishPost.updateMany({
        where: { clipJobId: clip.id, status: 'AWAITING_APPROVAL' },
        data: { status: 'BLOCKED', errorMessage: CAMPAIGN_BLOCK_MESSAGE },
      });
    } else {
      await tx.publishPost.updateMany({
        where: { clipJobId: clip.id, status: 'BLOCKED', errorMessage: CAMPAIGN_BLOCK_MESSAGE },
        data: { status: 'AWAITING_APPROVAL', errorMessage: null },
      });
    }
    if (approvedAhead && approvalStatus === 'APPROVED') {
      // Posts added while the clip was being made wait for its approval, and this is it: no person comes after it.
      // Each keeps the time picked for it; one without a time goes out now.
      const added = { clipJobId: clip.id, status: 'AWAITING_APPROVAL', externalPostId: null };
      await tx.publishPost.updateMany({ where: { ...added, scheduledFor: null }, data: { scheduledFor: now } });
      await tx.publishPost.updateMany({ where: added, data: { status: 'SCHEDULED', errorMessage: null } });
    }
  });
  return { status: combined.status, score: combined.score, autoPublish, campaigns: perCampaign.length };
}

/** Re-checks the recent clips a campaign covers (or covered) after its rules or scope changed. */
export async function reevaluateCampaignClips(prisma: PrismaClient, campaignId: string, workspaceId: string) {
  const campaign = await prisma.campaign.findFirst({ where: { id: campaignId, workspaceId }, include: { creators: { select: { creatorId: true } } } });
  const clips = await prisma.clipJob.findMany({
    where: {
      workspaceId, executionStatus: 'COMPLETED', approvalStatus: { not: 'REJECTED' },
      createdAt: { gte: new Date(Date.now() - 60 * 86_400_000) },
      OR: [
        ...(campaign ? [{ creatorId: { in: campaign.creators.map((c) => c.creatorId) } }] : []),
        { complianceResults: { some: { campaignId } } },
      ],
    },
    select: { id: true }, orderBy: { createdAt: 'desc' }, take: 500,
  });
  for (const { id } of clips) await evaluateClipCampaigns(prisma, id);
  return clips.length;
}

/**
 * One pass of the engine: handles queued events, then picks up any rendered clip that was never
 * evaluated (a safety net for paths that finish a clip without an event).
 */
export async function runCampaignEngine(prisma: PrismaClient, log?: (event: Record<string, unknown>) => void) {
  let evaluated = 0;
  for (const event of await claimEngineEvents(prisma, ['clip.ready', 'campaign.rules_changed'])) {
    try {
      if (event.type === 'clip.ready') {
        if (await evaluateClipCampaigns(prisma, event.subjectId)) evaluated += 1;
      } else {
        evaluated += await reevaluateCampaignClips(prisma, event.subjectId, event.workspaceId);
      }
      await completeEngineEvent(prisma, event.id);
    } catch (error) {
      log?.({ event: 'CAMPAIGN_ENGINE_EVENT_FAILED', id: event.id, type: event.type, error: error instanceof Error ? error.message : String(error) });
      await failEngineEvent(prisma, event, error);
    }
  }
  const missed = await prisma.clipJob.findMany({
    where: { executionStatus: 'COMPLETED', campaignEvaluatedAt: null, updatedAt: { lt: new Date(Date.now() - 60_000) } },
    select: { id: true }, take: 25,
  });
  for (const { id } of missed) {
    try {
      if (await evaluateClipCampaigns(prisma, id)) evaluated += 1;
    } catch (error) {
      log?.({ event: 'CAMPAIGN_ENGINE_CLIP_FAILED', clipId: id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return evaluated;
}

// ---- Reporting ----------------------------------------------------------------------------------

export async function campaignReport(prisma: PrismaClient, workspaceId: string, campaignId: string, from?: Date, to?: Date) {
  const results = await prisma.complianceResult.findMany({
    where: {
      workspaceId, campaignId,
      ...(from || to ? { clip: { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } } : {}),
    },
    include: {
      clip: {
        select: {
          id: true, title: true, durationSec: true, approvalStatus: true, createdAt: true,
          creator: { select: { displayName: true } },
          publishPosts: { select: { status: true } },
        },
      },
    },
    orderBy: { evaluatedAt: 'desc' }, take: 2000,
  });
  const totals = { clips: results.length, passed: 0, needsReview: 0, failed: 0, approved: 0, published: 0 };
  const byRule = new Map<string, { ruleId: string; label: string; failed: number; review: number; passed: number }>();
  const clips = results.map((result) => {
    if (result.status === 'PASSED') totals.passed += 1;
    else if (result.status === 'NEEDS_REVIEW') totals.needsReview += 1;
    else totals.failed += 1;
    if (result.clip.approvalStatus === 'APPROVED') totals.approved += 1;
    if (result.clip.publishPosts.some((p) => p.status === 'PUBLISHED_LIVE')) totals.published += 1;
    const checks = JSON.parse(result.checksJson) as ComplianceCheck[];
    for (const check of checks) {
      const row = byRule.get(check.ruleId) ?? { ruleId: check.ruleId, label: CAMPAIGN_RULE_LABELS[check.type] ?? check.type, failed: 0, review: 0, passed: 0 };
      if (check.outcome === 'FAIL') row.failed += 1;
      else if (check.outcome === 'REVIEW') row.review += 1;
      else if (check.outcome === 'PASS') row.passed += 1;
      byRule.set(check.ruleId, row);
    }
    return {
      clipId: result.clip.id, title: result.clip.title, creator: result.clip.creator.displayName,
      durationSec: result.clip.durationSec, createdAt: result.clip.createdAt, approvalStatus: result.clip.approvalStatus,
      status: result.status, score: result.score, evaluatedAt: result.evaluatedAt,
      problems: checks.filter((c) => c.outcome === 'FAIL' || c.outcome === 'REVIEW').map((c) => c.explanation),
    };
  });
  return { totals, rules: [...byRule.values()], clips };
}

export const csvCell = (value: unknown) => {
  const raw = value instanceof Date ? value.toISOString() : String(value ?? '');
  // A leading = + - @ would run as a formula in a spreadsheet; prefix it so it stays text.
  const text = /^[=+\-@\t]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const STATUS_WORDS: Record<string, string> = { PASSED: 'Passed', NEEDS_REVIEW: 'Needs review', FAILED: 'Failed' };

/** CSV for spreadsheets. */
export function campaignReportCsv(report: Awaited<ReturnType<typeof campaignReport>>) {
  const header = ['Clip', 'Creator', 'Length (s)', 'Made', 'Brand check', 'Score', 'Review', 'Problems'];
  const rows = report.clips.map((c) => [
    c.title, c.creator, Math.round(c.durationSec), c.createdAt, STATUS_WORDS[c.status] ?? c.status, c.score,
    c.approvalStatus.replace(/_/g, ' ').toLowerCase(), c.problems.join(' | '),
  ]);
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
}
