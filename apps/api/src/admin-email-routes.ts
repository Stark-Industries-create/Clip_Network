import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  BroadcastPreviewSchema, BroadcastSendSchema, SAAS_PLANS, type BroadcastAudience, type BroadcastMessage,
} from '@clip-network/shared';
import { requireSuperAdmin } from './auth.js';
import { journeyReport } from './admin-console-routes.js';
import { renderBrandedEmail, sendTransactionalEmail, SUPPORT_EMAIL, type EmailClip, type EmailTemplateKind } from './integrations/email.js';
import { settingPreview, settingSource } from './platform-settings.js';
import { SharedRateLimiter } from './services/rate-limit.js';
import { NEAR_LIMIT_EMAIL, NUDGES, TIPS_FOOTER, digestEmail, digestMessage, digestStats, unfinishedCheckoutEmail, wantsTips, winbackEmail } from './services/lifecycle-emails.js';
import { emailClips, unsubscribeUrl } from './services/email-links.js';
import { loadUpgradeReady } from './services/saas-kpis.js';
import { APPROVAL_REMINDER_EMAIL } from './services/approval-reminder.js';
import { WAITLIST_APPROVED_EMAIL, WAITLIST_JOINED_EMAIL } from './waitlist-routes.js';

/**
 * The admin Email page (apps/web/src/app/admin/email): whether email can be sent, what the automatic emails are and
 * how often they went out, a preview of every template, a test send of any of them to the admin, a broadcast to a
 * chosen audience, and where sign-ups come from. Company admins only (requireSuperAdmin).
 *
 * A broadcast goes only to verified addresses: accounts with a verified email who left "Tips and weekly summary"
 * on, or waitlist people who confirmed their address. People near their Free limit get the upgrade email with their
 * own numbers and clips, at most once in 30 days. The admin confirms the exact recipient count before it goes;
 * it is rate limited and recorded in the audit log when it starts and when it ends.
 */

type AuditFn = (action: string, entityType: string, entityId: string, details: unknown, workspaceId?: string, userId?: string) => Promise<void>;
type Send = typeof sendTransactionalEmail;
type EmailParams = Parameters<typeof renderBrandedEmail>[1];

const DAY_MS = 86_400_000;
/** At most this many people per broadcast; a bigger send belongs in a proper mailing tool. */
export const BROADCAST_MAX_RECIPIENTS = 2000;
export const BROADCASTS_PER_DAY = 3;
/** Someone who got the near-limit email is left out of the next one for this long. */
const NEAR_LIMIT_GAP_MS = 30 * DAY_MS;
const NEAR_LIMIT_KEY = 'near-limit';
/** Stands in for a person's own numbers in previews and test sends. */
const SAMPLE_USAGE = { used: 9, limit: SAAS_PLANS.FREE.monthlyClipLimit };

// ---------------------------------------------------------------------------------------------------------------
// Templates

type NudgeKey = 'nudge-starter' | 'nudge-replay' | 'nudge-autoclip' | 'nudge-autopilot';

interface TemplateSample {
  id: string;
  name: string;
  group: 'Account' | 'Billing' | 'Clips' | 'Onboarding' | 'Waitlist';
  /** When it is sent, in plain words. */
  trigger: string;
  kind: EmailTemplateKind;
  params: (ctx: { appUrl: string; siteUrl: string; name: string }) => EmailParams;
}

const NUDGE_INFO: Record<NudgeKey, { name: string; trigger: string }> = {
  'nudge-replay': { name: 'First clip nudge', trigger: 'From 1 hour to 2 days after sign-up, while no stream has been added.' },
  'nudge-starter': { name: 'Starter nudge', trigger: 'Days 2 to 10, when clips are ready and the plan has no automatic clipping.' },
  'nudge-autoclip': { name: 'Auto-clip nudge', trigger: 'Days 2 to 7, when clips are ready but no channel is watched for new videos.' },
  'nudge-autopilot': { name: 'Autopilot nudge', trigger: 'Days 5 to 12, when a channel is watched but Autopilot is off.' },
};

/** Stand-ins for a person's own clips: stills of our style examples. */
const sampleClips = (appUrl: string, siteUrl: string) => [
  { title: 'Nobody tells you this about starting', durationSec: 41, imageUrl: `${siteUrl}/media/email/sample-podcast-premium.jpg`, url: `${appUrl}/clips` },
  { title: 'I said yes first', durationSec: 28, imageUrl: `${siteUrl}/media/email/sample-sports-hype.jpg`, url: `${appUrl}/clips` },
  { title: 'One hit left and we win', durationSec: 34, imageUrl: `${siteUrl}/media/email/sample-gaming.jpg`, url: `${appUrl}/clips` },
];

interface Usage { used: number; limit: number }

const fillUsage = (text: string, usage: Usage) => text.replaceAll('{used}', String(usage.used)).replaceAll('{limit}', String(usage.limit));

/** Every email Clip Network sends, with the same words the real send uses and sample values for the rest. */
export const EMAIL_TEMPLATES: TemplateSample[] = [
  {
    id: 'verify-email', name: 'Confirm your email', group: 'Account', kind: 'VERIFY_EMAIL',
    trigger: 'Right after sign-up, and when someone asks for a new link.',
    params: ({ appUrl, name }) => ({ recipientName: name, actionUrl: `${appUrl}/verify-email?token=sample` }),
  },
  {
    id: 'password-reset', name: 'Reset your password', group: 'Account', kind: 'PASSWORD_RESET',
    trigger: 'When someone asks to reset their password.',
    params: ({ appUrl, name }) => ({ recipientName: name, actionUrl: `${appUrl}/reset-password?token=sample` }),
  },
  {
    id: 'workspace-invite', name: 'Team invite', group: 'Account', kind: 'WORKSPACE_INVITE',
    trigger: 'When a workspace owner invites someone to the team.',
    params: ({ appUrl, name }) => ({ recipientName: name, workspaceName: 'Sample Studio', actionUrl: `${appUrl}/invite/sample` }),
  },
  {
    id: 'plan-activated', name: 'Plan activated', group: 'Billing', kind: 'SUBSCRIPTION_ACTIVATED',
    trigger: 'When a payment starts a paid plan.',
    params: ({ appUrl, name }) => ({ recipientName: name, workspaceName: 'Sample Studio', planName: SAAS_PLANS.PRO.name, actionUrl: `${appUrl}/billing` }),
  },
  {
    id: 'near-limit', name: 'Near the Free limit', group: 'Billing', kind: 'ACTIVITY',
    trigger: 'Only when an admin sends it, from Broadcast on this page. Shows their own numbers and clips.',
    params: ({ appUrl, siteUrl, name }) => ({
      recipientName: name, headline: fillUsage(NEAR_LIMIT_EMAIL.headline, SAMPLE_USAGE), message: fillUsage(NEAR_LIMIT_EMAIL.message, SAMPLE_USAGE),
      actionLabel: NEAR_LIMIT_EMAIL.label, actionUrl: `${appUrl}${NEAR_LIMIT_EMAIL.path}`, footnote: TIPS_FOOTER, note: NEAR_LIMIT_EMAIL.note, replyTo: SUPPORT_EMAIL,
      offer: { ...SAMPLE_USAGE, ...NEAR_LIMIT_EMAIL.offer }, clips: sampleClips(appUrl, siteUrl),
    }),
  },
  {
    id: 'checkout-unfinished', name: 'Unfinished checkout', group: 'Billing', kind: 'ACTIVITY',
    trigger: 'Once ever, about an hour after someone on Free opened checkout and no plan started.',
    params: ({ appUrl, name }) => {
      const copy = unfinishedCheckoutEmail('STARTER');
      return {
        recipientName: name, headline: copy.headline, message: copy.message, actionLabel: copy.label, actionUrl: `${appUrl}${copy.path}`,
        footnote: TIPS_FOOTER, note: copy.note, replyTo: SUPPORT_EMAIL,
      };
    },
  },
  {
    id: 'payment-failed', name: 'Payment failed', group: 'Billing', kind: 'PAYMENT_FAILED',
    trigger: 'When a renewal payment does not go through.',
    params: ({ appUrl, name }) => ({ recipientName: name, workspaceName: 'Sample Studio', actionUrl: `${appUrl}/billing` }),
  },
  {
    id: 'plan-cancelled', name: 'Plan cancelled', group: 'Billing', kind: 'SUBSCRIPTION_CANCELLED',
    trigger: 'When a subscription ends and the workspace is back on Free.',
    params: ({ appUrl, name }) => ({ recipientName: name, workspaceName: 'Sample Studio', actionUrl: `${appUrl}/billing` }),
  },
  {
    id: 'clips-ready', name: 'Clips ready', group: 'Clips', kind: 'ACTIVITY',
    trigger: 'When clips are ready to review, at most once an hour, to people who left Approvals on. Shows their own clips.',
    params: ({ appUrl, siteUrl, name }) => ({
      recipientName: name, headline: '3 clips from your recording are ready', message: 'Friday podcast, episode 12. The strongest one is first; the rest follow as they finish.',
      actionLabel: 'Watch and review', actionUrl: `${appUrl}/approvals`, clips: sampleClips(appUrl, siteUrl),
    }),
  },
  ...(Object.keys(NUDGE_INFO) as NudgeKey[]).map((key): TemplateSample => {
    const nudge = NUDGES[key];
    return {
      id: key, name: NUDGE_INFO[key].name, trigger: NUDGE_INFO[key].trigger, group: 'Onboarding', kind: 'ACTIVITY',
      params: ({ appUrl, name }) => ({
        recipientName: name, headline: nudge.headline, message: nudge.message, actionLabel: nudge.label, actionUrl: `${appUrl}${nudge.path}`,
        footnote: TIPS_FOOTER, progressStep: nudge.step, progressTotal: 3, progressLabel: nudge.stepLabel, ...(nudge.image ? { image: nudge.image } : {}),
      }),
    };
  }),
  {
    id: 'digest', name: 'Monday summary', group: 'Onboarding', kind: 'ACTIVITY',
    trigger: 'Mondays from 09:00 UTC, to owners whose workspace made clips in the past week.',
    params: ({ appUrl, siteUrl, name }) => {
      const copy = digestEmail(12, 3);
      const numbers = { made: 12, approved: 8, posted: 6, waiting: 3, clipsUsed: 42, clipLimit: SAAS_PLANS.STARTER.monthlyClipLimit };
      return {
        recipientName: name, headline: copy.headline, actionLabel: copy.label, actionUrl: `${appUrl}${copy.path}`, footnote: TIPS_FOOTER,
        message: digestMessage(numbers) ?? '', stats: digestStats(numbers), statsIntro: copy.statsIntro, clips: sampleClips(appUrl, siteUrl),
      };
    },
  },
  {
    id: 'winback', name: 'Win-back', group: 'Onboarding', kind: 'ACTIVITY',
    trigger: 'Once ever, after 14 days with no sign-in and no clips made.',
    params: ({ appUrl, name }) => {
      const copy = winbackEmail(0);
      return {
        recipientName: name, headline: copy.headline, message: copy.message, actionLabel: copy.label, actionUrl: `${appUrl}${copy.path}`,
        footnote: TIPS_FOOTER, ...(copy.image ? { image: copy.image } : {}),
      };
    },
  },
  {
    id: 'waitlist-joined', name: 'Joined the waitlist', group: 'Waitlist', kind: 'ACTIVITY',
    trigger: 'When someone joins the waitlist.',
    params: ({ siteUrl, name }) => ({ recipientName: name, ...WAITLIST_JOINED_EMAIL, actionUrl: `${siteUrl}/waitlist` }),
  },
  {
    id: 'waitlist-approved', name: 'Beta spot ready', group: 'Waitlist', kind: 'ACTIVITY',
    trigger: 'When an admin approves someone on the Waitlist page.',
    params: ({ appUrl, name }) => ({ recipientName: name, ...WAITLIST_APPROVED_EMAIL, actionUrl: `${appUrl}/register` }),
  },
  {
    id: 'approval-reminder', name: 'Approval reminder', group: 'Waitlist', kind: 'ACTIVITY',
    trigger: 'Once, 3 days after approval, to people who have not created an account.',
    params: ({ appUrl, name }) => ({ recipientName: name, ...APPROVAL_REMINDER_EMAIL, actionUrl: `${appUrl}/register` }),
  },
];

function urls() {
  const appUrl = (process.env['PUBLIC_APP_URL']?.trim() || 'https://app.clipnetwork.io').replace(/\/$/, '');
  const siteUrl = (process.env['PUBLIC_SITE_URL']?.trim() || 'https://clipnetwork.io').replace(/\/$/, '');
  return { appUrl, siteUrl };
}

// ---------------------------------------------------------------------------------------------------------------
// Broadcast audience

export interface Recipient {
  email: string; name: string | null; userId: string | null;
  /** The workspace near its limit, when that is why they are on the list. */
  near?: Usage & { workspaceId: string };
}
export interface AudienceResult {
  recipients: Recipient[];
  /** Everyone the filters matched, before the exclusions. */
  matched: number;
  excluded: { unverified: number; optedOut: number; registered: number; recent: number };
}

function dayRange(from?: string, to?: string) {
  if (!from && !to) return undefined;
  return {
    ...(from ? { gte: new Date(`${from}T00:00:00.000Z`) } : {}),
    ...(to ? { lt: new Date(new Date(`${to}T00:00:00.000Z`).getTime() + DAY_MS) } : {}),
  };
}

/** Who a broadcast with these filters would go to, and who the rules leave out. */
export async function broadcastAudience(prisma: PrismaClient, filters: BroadcastAudience): Promise<AudienceResult> {
  const created = dayRange(filters.from, filters.to);
  const excluded = { unverified: 0, optedOut: 0, registered: 0, recent: 0 };
  const recipients: Recipient[] = [];

  if (filters.audience === 'waitlist') {
    const entries = await prisma.waitlistEntry.findMany({
      where: { status: 'APPROVED', ...(created ? { createdAt: created } : {}) },
      select: { email: true, name: true, confirmedAt: true }, orderBy: { createdAt: 'asc' }, take: 20_000,
    });
    const registered = new Set<string>();
    // IN lists in chunks: Postgres takes at most 32,767 bound values in one query.
    for (let i = 0; i < entries.length; i += 5000) {
      const chunk = entries.slice(i, i + 5000).map((e) => e.email.toLowerCase());
      for (const u of await prisma.user.findMany({ where: { email: { in: chunk } }, select: { email: true } })) registered.add(u.email.toLowerCase());
    }
    for (const entry of entries) {
      if (registered.has(entry.email.toLowerCase())) { excluded.registered += 1; continue; }
      if (!entry.confirmedAt) { excluded.unverified += 1; continue; }
      recipients.push({ email: entry.email, name: entry.name, userId: null });
    }
    return { recipients, matched: entries.length, excluded };
  }

  const and: Prisma.UserWhereInput[] = [];
  if (filters.plan) and.push({ memberships: { some: { workspace: { planTier: filters.plan } } } });
  if (filters.noClip) and.push({ memberships: { none: { workspace: { clips: { some: { executionStatus: 'COMPLETED' } } } } } });
  if (filters.hitLimit) and.push({ memberships: { some: { workspace: { conversionEvents: { some: { eventName: 'LIMIT_REACHED' } } } } } });
  // Only owners can change the plan. Someone who already pays for another workspace is not asked again.
  const near = new Map(filters.nearLimit ? (await loadUpgradeReady(prisma)).map((w) => [w.id, { workspaceId: w.id, used: w.clipsUsed, limit: w.clipLimit }]) : []);
  if (filters.nearLimit) {
    and.push(
      { memberships: { some: { role: 'OWNER', workspaceId: { in: [...near.keys()] } } } },
      { memberships: { none: { role: 'OWNER', workspace: { planTier: { not: 'FREE' } } } } },
    );
  }
  const users = await prisma.user.findMany({
    where: { status: 'ACTIVE', deletionScheduledAt: null, ...(created ? { createdAt: created } : {}), ...(and.length ? { AND: and } : {}) },
    select: {
      id: true, email: true, name: true, emailVerifiedAt: true, notificationPrefsJson: true,
      memberships: { where: { role: 'OWNER', workspaceId: { in: [...near.keys()] } }, select: { workspaceId: true } },
    },
    orderBy: { createdAt: 'asc' }, take: 20_000,
  });
  const recent = new Set(filters.nearLimit
    ? (await prisma.lifecycleEmail.findMany({ where: { key: NEAR_LIMIT_KEY, sentAt: { gte: new Date(Date.now() - NEAR_LIMIT_GAP_MS) } }, select: { userId: true } })).map((r) => r.userId)
    : []);
  for (const user of users) {
    if (!user.emailVerifiedAt) { excluded.unverified += 1; continue; }
    if (!wantsTips(user.notificationPrefsJson)) { excluded.optedOut += 1; continue; }
    if (recent.has(user.id)) { excluded.recent += 1; continue; }
    // With two such workspaces, the fuller one is the one to write about.
    const [workspace] = user.memberships.flatMap((m) => near.get(m.workspaceId) ?? []).sort((a, b) => b.used / b.limit - a.used / a.limit);
    recipients.push({ email: user.email, name: user.name, userId: user.id, ...(workspace ? { near: workspace } : {}) });
  }
  return { recipients, matched: users.length, excluded };
}

/** Under every broadcast, so people know where to ask. */
const HELP_NOTE = `Questions, or need a hand? Reply to this email or write to ${SUPPORT_EMAIL}.`;
const WAITLIST_FOOTNOTE = 'You get this because you were let into the Clip Network beta.';

function broadcastParams(audience: BroadcastAudience, message: { [K in keyof BroadcastMessage]?: string | undefined }, name: string | null, userId: string | null, own: { usage?: Usage; clips?: EmailClip[] } = {}) {
  const fill = (text: string) => (own.usage ? fillUsage(text, own.usage) : text);
  const stop = userId ? unsubscribeUrl(userId) : null;
  const { appUrl } = urls();
  const path = message.actionPath?.trim() || (audience.audience === 'waitlist' ? '/register' : '/dashboard');
  return {
    kind: 'ACTIVITY' as const,
    ...(name ? { recipientName: name } : {}),
    headline: fill(message.headline?.trim() || 'Your subject line'),
    message: fill(message.message?.trim() || 'Your message appears here.'),
    actionLabel: message.actionLabel?.trim() || (audience.audience === 'waitlist' ? 'Create my workspace' : 'Open Clip Network'),
    actionUrl: `${appUrl}${path}`,
    footnote: audience.audience === 'waitlist' ? WAITLIST_FOOTNOTE : TIPS_FOOTER,
    note: audience.nearLimit ? NEAR_LIMIT_EMAIL.note : HELP_NOTE,
    replyTo: SUPPORT_EMAIL,
    ...(own.usage ? { offer: { used: own.usage.used, limit: own.usage.limit, ...NEAR_LIMIT_EMAIL.offer } } : {}),
    ...(own.clips?.length ? { clips: own.clips } : {}),
    ...(stop && audience.audience !== 'waitlist' ? { unsubscribeUrl: stop } : {}),
  };
}

/** Masks an address for lists staff may screenshot: "jo•••@example.com". */
export function maskEmail(email: string) {
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 2)}•••@${domain}`;
}

function tally(values: Array<string | null>, limit = 8) {
  const counts = new Map<string, number>();
  for (const value of values) {
    const label = value?.trim() || 'None recorded';
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count).slice(0, limit);
}

function utmSource(json: string | null) {
  if (!json) return null;
  try {
    const value = (JSON.parse(json) as Record<string, unknown>)['source'];
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

function parseDetails(raw: string): Record<string, unknown> {
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === 'object' ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function limited(reply: FastifyReply, retryAfterSec: number, error: string) {
  return reply.header('Retry-After', String(retryAfterSec)).status(429).send({ success: false, errorCode: 'RATE_LIMITED', error });
}

// ---------------------------------------------------------------------------------------------------------------
// Routes

export function registerAdminEmailRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
  deps: { logAudit: AuditFn; send?: Send; gapMs?: number },
) {
  const send = deps.send ?? sendTransactionalEmail;
  // Resend allows a few requests a second; a short gap between emails keeps a broadcast under it.
  const gapMs = deps.gapMs ?? Number(process.env['EMAIL_BROADCAST_GAP_MS'] ?? 600);
  const testLimiter = new SharedRateLimiter(prisma, 'admin-email-test', 20, 60 * 60_000);
  const broadcastLimiter = new SharedRateLimiter(prisma, 'admin-email-broadcast', BROADCASTS_PER_DAY, 24 * 60 * 60_000);
  let sending = false;

  /** Everything the page shows except the previews: sending status, automatic emails, broadcasts and sources. */
  app.get('/api/v1/admin/email', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const now = Date.now();
    const d7 = new Date(now - 7 * DAY_MS);
    const d30 = new Date(now - 30 * DAY_MS);
    const d90 = new Date(now - 90 * DAY_MS);

    const [lifecycle, waitlistRows, broadcastLogs, referralRows, users, journey] = await Promise.all([
      prisma.lifecycleEmail.findMany({ where: { sentAt: { gte: d30 } }, select: { key: true, sentAt: true }, take: 200_000 }),
      prisma.waitlistEntry.findMany({
        where: { OR: [{ createdAt: { gte: d30 } }, { approvedAt: { gte: d30 } }, { approvalReminderAt: { gte: d30 } }] },
        select: { createdAt: true, approvedAt: true, approvalReminderAt: true }, take: 200_000,
      }),
      prisma.auditLog.findMany({
        where: { action: { in: ['ADMIN_EMAIL_BROADCAST_STARTED', 'ADMIN_EMAIL_BROADCAST_FINISHED'] } },
        orderBy: { createdAt: 'desc' }, take: 40, select: { action: true, entityId: true, details: true, createdAt: true },
      }),
      prisma.waitlistEntry.findMany({ where: { referredById: { not: null } }, select: { referredById: true, confirmedAt: true }, take: 100_000 }),
      prisma.user.findMany({ where: { createdAt: { gte: d90 } }, select: { signupReferrer: true, signupUtm: true }, take: 100_000 }),
      journeyReport(prisma, d90),
    ]);

    const lastLifecycle = async (where: Prisma.LifecycleEmailWhereInput) =>
      (await prisma.lifecycleEmail.findFirst({ where, orderBy: { sentAt: 'desc' }, select: { sentAt: true } }))?.sentAt ?? null;
    const lifecycleCount = (match: (key: string) => boolean) => ({
      sent7: lifecycle.filter((r) => match(r.key) && r.sentAt >= d7).length,
      sent30: lifecycle.filter((r) => match(r.key)).length,
    });
    type WaitField = 'createdAt' | 'approvedAt' | 'approvalReminderAt';
    const waitCount = (field: WaitField) => ({
      sent7: waitlistRows.filter((r) => { const at = r[field]; return at !== null && at >= d7; }).length,
      sent30: waitlistRows.filter((r) => { const at = r[field]; return at !== null && at >= d30; }).length,
    });
    const lastWaitlist = async (field: WaitField) => {
      const row = await prisma.waitlistEntry.findFirst({
        where: field === 'createdAt' ? {} : { [field]: { not: null } }, orderBy: { [field]: 'desc' }, select: { createdAt: true, approvedAt: true, approvalReminderAt: true },
      });
      return row?.[field] ?? null;
    };

    const automatic = await Promise.all([
      ...(Object.keys(NUDGE_INFO) as NudgeKey[]).map(async (key) => ({ id: key, ...lifecycleCount((k) => k === key), lastSentAt: await lastLifecycle({ key }) })),
      (async () => ({ id: 'digest', ...lifecycleCount((k) => k.startsWith('digest:')), lastSentAt: await lastLifecycle({ key: { startsWith: 'digest:' } }) }))(),
      (async () => ({ id: 'winback', ...lifecycleCount((k) => k === 'winback'), lastSentAt: await lastLifecycle({ key: 'winback' }) }))(),
      (async () => ({ id: 'waitlist-joined', ...waitCount('createdAt'), lastSentAt: await lastWaitlist('createdAt') }))(),
      (async () => ({ id: 'waitlist-approved', ...waitCount('approvedAt'), lastSentAt: await lastWaitlist('approvedAt') }))(),
      (async () => ({ id: 'approval-reminder', ...waitCount('approvalReminderAt'), lastSentAt: await lastWaitlist('approvalReminderAt') }))(),
    ]);
    const templateById = new Map(EMAIL_TEMPLATES.map((t) => [t.id, t]));

    // Broadcasts: the started record says who and what; the finished record, how many went out.
    const finished = new Map(broadcastLogs.filter((l) => l.action === 'ADMIN_EMAIL_BROADCAST_FINISHED').map((l) => [l.entityId, parseDetails(l.details)]));
    const broadcasts = broadcastLogs.filter((l) => l.action === 'ADMIN_EMAIL_BROADCAST_STARTED').slice(0, 10).map((l) => {
      const start = parseDetails(l.details);
      const end = finished.get(l.entityId);
      return {
        id: l.entityId, startedAt: l.createdAt, headline: typeof start['headline'] === 'string' ? start['headline'] : '',
        audience: start['audience'] ?? null, recipients: Number(start['recipients'] ?? 0),
        delivered: end ? Number(end['delivered'] ?? 0) : null, failed: end ? Number(end['failed'] ?? 0) : null,
        status: end ? 'FINISHED' as const : 'SENDING' as const,
      };
    });

    // Waitlist referrals: who shares their invite link, and how many friends confirmed.
    const perReferrer = new Map<string, { joined: number; confirmed: number }>();
    for (const row of referralRows) {
      if (!row.referredById) continue;
      const entry = perReferrer.get(row.referredById) ?? { joined: 0, confirmed: 0 };
      entry.joined += 1;
      if (row.confirmedAt) entry.confirmed += 1;
      perReferrer.set(row.referredById, entry);
    }
    const topIds = [...perReferrer].sort((a, b) => b[1].confirmed - a[1].confirmed || b[1].joined - a[1].joined).slice(0, 5);
    const topEntries = topIds.length
      ? await prisma.waitlistEntry.findMany({ where: { id: { in: topIds.map(([id]) => id) } }, select: { id: true, email: true, name: true } })
      : [];
    const entryById = new Map(topEntries.map((e) => [e.id, e]));

    return {
      success: true,
      data: {
        sending: {
          apiKey: settingSource('RESEND_API_KEY') !== 'MISSING',
          from: settingSource('EMAIL_FROM') !== 'MISSING' ? settingPreview('EMAIL_FROM') : null,
          appUrl: Boolean(process.env['PUBLIC_APP_URL']?.trim()),
        },
        automatic: automatic.map((row) => ({ ...row, name: templateById.get(row.id)?.name ?? row.id, trigger: templateById.get(row.id)?.trigger ?? '' })),
        templates: EMAIL_TEMPLATES.map(({ id, name, group, trigger }) => ({ id, name, group, trigger })),
        broadcasts,
        // The composer fills this in when the audience is people near their limit; the admin can change it.
        nearLimitEmail: { headline: NEAR_LIMIT_EMAIL.headline, message: NEAR_LIMIT_EMAIL.message, actionLabel: NEAR_LIMIT_EMAIL.label, actionPath: NEAR_LIMIT_EMAIL.path },
        limits: { maxRecipients: BROADCAST_MAX_RECIPIENTS, perDay: BROADCASTS_PER_DAY },
        marketing: {
          referrals: {
            sharers: perReferrer.size,
            joined: referralRows.length,
            confirmed: referralRows.filter((r) => r.confirmedAt).length,
            top: topIds.map(([id, counts]) => {
              const entry = entryById.get(id);
              return { label: entry?.name?.trim() || (entry ? maskEmail(entry.email) : 'Removed'), ...counts };
            }),
          },
          // The same report admin Analytics shows, over the last 90 days.
          journey,
          referrers: tally(users.map((u) => u.signupReferrer)),
          utmSources: tally(users.map((u) => utmSource(u.signupUtm))),
          accounts90d: users.length,
        },
      },
    };
  });

  /** One template rendered with sample values, addressed to the admin. */
  app.get('/api/v1/admin/email/templates/:id', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const template = EMAIL_TEMPLATES.find((t) => t.id === (request.params as { id: string }).id);
    if (!template) return reply.status(404).send({ success: false, error: 'There is no email with that name.' });
    const me = await prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true } });
    const rendered = renderBrandedEmail(template.kind, template.params({ ...urls(), name: me?.name || 'there' }));
    return { success: true, data: { id: template.id, ...rendered } };
  });

  /** Sends one template to the signed-in admin's own address. */
  app.post('/api/v1/admin/email/templates/:id/test', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const template = EMAIL_TEMPLATES.find((t) => t.id === (request.params as { id: string }).id);
    if (!template) return reply.status(404).send({ success: false, error: 'There is no email with that name.' });
    const rate = await testLimiter.check(`test:${ctx.userId}`);
    if (!rate.allowed) return limited(reply, rate.retryAfterSec, `You can send 20 test emails an hour. Try again in ${Math.ceil(rate.retryAfterSec / 60)} minutes.`);
    const me = await prisma.user.findUnique({ where: { id: ctx.userId }, select: { email: true, name: true } });
    if (!me?.email) return reply.status(400).send({ success: false, error: 'Your account has no email address.' });
    const result: { delivered: boolean; mode?: string; error?: string } = await send({
      to: me.email, kind: template.kind, ...template.params({ ...urls(), name: me.name || 'there' }),
    }).catch(() => ({ delivered: false }));
    await deps.logAudit('ADMIN_EMAIL_TEMPLATE_TEST', 'EmailTemplate', template.id, { delivered: result.delivered, mode: result.mode ?? null }, undefined, ctx.userId);
    if (!result.delivered) {
      return reply.status(502).send({ success: false, error: result.error || 'The email did not send. Check Email (Resend) in Connected services.' });
    }
    return { success: true, data: { to: me.email, mode: result.mode ?? null } };
  });

  /**
   * The live recipient count for the composer's filters, with the message rendered for the admin's own name, so no
   * customer's name appears on screen (each recipient gets their own name).
   */
  app.post('/api/v1/admin/email/broadcast/preview', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const parsed = BroadcastPreviewSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, errorCode: 'VALIDATION_ERROR', error: parsed.error.issues[0]?.message ?? 'Check the filters.' });
    const { audience, message = {} } = parsed.data;
    const [result, me] = await Promise.all([
      broadcastAudience(prisma, audience),
      prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true } }),
    ]);
    const rendered = renderBrandedEmail('ACTIVITY', broadcastParams(audience, message, me?.name || null, ctx.userId,
      audience.nearLimit ? { usage: SAMPLE_USAGE, clips: sampleClips(urls().appUrl, urls().siteUrl) } : {}));
    return {
      success: true,
      data: {
        recipients: result.recipients.length, matched: result.matched, excluded: result.excluded,
        tooMany: result.recipients.length > BROADCAST_MAX_RECIPIENTS, preview: rendered,
      },
    };
  });

  /** Sends a broadcast. The admin must confirm the current recipient count; emails go out one by one in the background. */
  app.post('/api/v1/admin/email/broadcast', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const parsed = BroadcastSendSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, errorCode: 'VALIDATION_ERROR', error: parsed.error.issues[0]?.message ?? 'Check the message.' });
    const { audience, message, confirmCount } = parsed.data;
    if (process.env['NODE_ENV'] === 'production' && settingSource('RESEND_API_KEY') === 'MISSING') {
      return reply.status(400).send({ success: false, error: 'Email is not set up. Add a Resend key and a From address in Connected services first.' });
    }
    if (sending) return reply.status(409).send({ success: false, error: 'Another broadcast is still sending. Wait for it to finish.' });
    const result = await broadcastAudience(prisma, audience);
    if (!result.recipients.length) return reply.status(400).send({ success: false, error: 'No one matches these filters.' });
    if (result.recipients.length > BROADCAST_MAX_RECIPIENTS) {
      return reply.status(400).send({ success: false, error: `A broadcast can go to at most ${BROADCAST_MAX_RECIPIENTS} people. Narrow the filters.` });
    }
    if (result.recipients.length !== confirmCount) {
      return reply.status(409).send({
        success: false, errorCode: 'AUDIENCE_CHANGED',
        error: `The audience is now ${result.recipients.length} people, not ${confirmCount}. Check it and confirm again.`,
      });
    }
    const rate = await broadcastLimiter.check(`broadcast:${ctx.userId}`);
    if (!rate.allowed) {
      return limited(reply, rate.retryAfterSec, `You can send ${BROADCASTS_PER_DAY} broadcasts a day. Try again in ${Math.ceil(rate.retryAfterSec / 3600)} hours.`);
    }

    const id = randomUUID();
    sending = true;
    try {
      await deps.logAudit('ADMIN_EMAIL_BROADCAST_STARTED', 'EmailBroadcast', id, {
        headline: message.headline, audience, recipients: result.recipients.length,
        // Account ids only, never addresses; waitlist people are counted.
        userIds: result.recipients.flatMap((r) => (r.userId ? [r.userId] : [])),
      }, undefined, ctx.userId);
    } catch (error) {
      sending = false;
      throw error;
    }

    const run = async () => {
      let delivered = 0;
      let failed = 0;
      try {
        for (const [i, person] of result.recipients.entries()) {
          if (i > 0 && gapMs > 0) await new Promise((resolve) => setTimeout(resolve, gapMs));
          // Their own clips are a bonus: without them the email still goes.
          const own = person.near ? { usage: person.near, clips: await emailClips(prisma, person.near.workspaceId, { latest: true }).catch(() => []) } : {};
          const sent = await send({ to: person.email, ...broadcastParams(audience, message, person.name, person.userId, own) }).catch(() => ({ delivered: false }));
          if (sent.delivered) delivered += 1; else failed += 1;
          if (sent.delivered && person.near && person.userId) {
            const at = { userId: person.userId, key: NEAR_LIMIT_KEY };
            await prisma.lifecycleEmail.upsert({ where: { userId_key: at }, create: at, update: { sentAt: new Date() } }).catch(() => undefined);
          }
        }
      } finally {
        sending = false;
        await deps.logAudit('ADMIN_EMAIL_BROADCAST_FINISHED', 'EmailBroadcast', id, { delivered, failed }, undefined, ctx.userId).catch(() => undefined);
      }
    };
    void run();
    return reply.status(202).send({ success: true, data: { id, recipients: result.recipients.length } });
  });
}
