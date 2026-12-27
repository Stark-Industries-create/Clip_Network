import { Prisma, type PrismaClient } from '@prisma/client';
import { NotificationPreferencesSchema, planFor, SAAS_PLANS, type PlanTier } from '@clip-network/shared';
import { isLiveEmailConfigured, sendTransactionalEmail, SUPPORT_EMAIL, type EmailClip, type EmailImage, type EmailStat } from '../integrations/email.js';
import { emailClips, unsubscribeUrl } from './email-links.js';

/**
 * Lifecycle emails (docs/FUNNEL_PLAN.md, phase 3), each sent at most once per person and key (LifecycleEmail):
 *
 * - Onboarding nudges, only while the step is still not done: no recording an hour after sign-up; a clip but no
 *   watched channel on days 2-7; a watched channel but Autopilot off on days 5-12.
 * - A Monday summary of the past week for workspaces that had activity.
 * - One email about an hour after someone on Free opened checkout and no plan started. Once ever.
 * - One win-back email after 14 days with no sign-in and no clips made, never repeated.
 *
 * Only to workspace owners with a verified address who left "Tips and weekly summary" on (settings).
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type NudgeKey = 'nudge-starter' | 'nudge-replay' | 'nudge-autoclip' | 'nudge-autopilot';

export interface NudgeState {
  ageMs: number;
  recordings: number;
  clipsReady: number;
  watchedChannels: number;
  autopilot: boolean;
  /** Whether the plan watches channels (Starter and up). */
  automation: boolean;
}

/** The one onboarding nudge due for this state, or null. Pure, so the rules are tested on their own. */
export function nextNudge(state: NudgeState): NudgeKey | null {
  const { ageMs } = state;
  if (ageMs >= HOUR && ageMs <= 2 * DAY && state.recordings === 0) return 'nudge-replay';
  // Their first clips are ready and the plan stops at pasting: say once what the next plan does.
  if (!state.automation) return ageMs >= 2 * DAY && ageMs <= 10 * DAY && state.clipsReady > 0 ? 'nudge-starter' : null;
  if (ageMs >= 2 * DAY && ageMs <= 7 * DAY && state.clipsReady > 0 && state.watchedChannels === 0) return 'nudge-autoclip';
  if (ageMs >= 5 * DAY && ageMs <= 12 * DAY && state.watchedChannels > 0 && !state.autopilot) return 'nudge-autopilot';
  return null;
}

export const NUDGES: Record<NudgeKey, { headline: string; message: string; label: string; path: string; step: number; stepLabel: string; image?: EmailImage }> = {
  'nudge-replay': {
    headline: 'Your first clip is one link away',
    message: 'Paste a link to one past stream or video. We find the strongest moment, frame it for phones and add the captions. You get an email when it is ready.',
    label: 'Paste a link', path: '/onboarding', step: 1, stepLabel: 'your first clip', image: 'clips',
  },
  'nudge-starter': {
    headline: 'Your next stream could clip itself',
    message: `Your first clips are ready. On Starter, every new stream on your channel is clipped without you pasting a link, and you get ${SAAS_PLANS.STARTER.monthlyClipLimit} clips a month for $${SAAS_PLANS.STARTER.priceMonthlyUsd}. If it is not for you, ask within 14 days and you get the money back.`,
    label: 'See Starter', path: '/settings/billing', step: 2, stepLabel: 'clip every stream', image: 'autoClip',
  },
  'nudge-autoclip': {
    headline: 'Skip the pasting from now on',
    message: 'Your clips are ready. Turn on auto-clip for your channel, and each new video on it is clipped without you doing anything.',
    label: 'Turn on auto-clip', path: '/creators', step: 2, stepLabel: 'clip every stream', image: 'autoClip',
  },
  'nudge-autopilot': {
    headline: 'Let the good clips approve themselves',
    message: 'Choose how long you want to review a clip. If it passes every check and that time is up, Autopilot approves it. Flagged clips always wait for you.',
    label: 'Set up Autopilot', path: '/settings/workspace', step: 3, stepLabel: 'post on autopilot',
  },
};

/**
 * The upgrade email an admin sends to people near their Free limit (admin Email page). {used} and {limit} are filled
 * in per person. One offer, one button, the way back out, then a question they can answer.
 */
export const NEAR_LIMIT_EMAIL = {
  headline: 'You have used {used} of your {limit} free clips',
  message: [
    'Free stops at {limit} clips a month, so the best moments of your next stream may not get clipped.',
    'Try Starter. If it is not for you, ask within 14 days and you get all your money back.',
  ].join('\n\n'),
  note: `Is something holding you back, or do you want help setting up your channel? Reply to this email or write to ${SUPPORT_EMAIL}.`,
  offer: {
    planName: SAAS_PLANS.STARTER.name, priceUsd: SAAS_PLANS.STARTER.priceMonthlyUsd,
    gives: [
      `${SAAS_PLANS.STARTER.monthlyClipLimit} clips a month`,
      `${SAAS_PLANS.STARTER.monthlyAnalysisHours} hours of video a month`,
      'Every clip in full HD, with no watermark',
      'Every editing style, and your own',
      'New streams on your channel clipped for you',
    ],
  },
  label: 'Get Starter', path: '/settings/billing?checkout=starter',
};

/**
 * After a checkout that did not end in a plan. We only know that no plan started, not why: the bank's own confirmation
 * may have failed, or the person closed the page. So it says what is true and how to go on. The link goes straight back
 * to checkout (`again`), also for someone without a finished clip.
 */
export function unfinishedCheckoutEmail(plan: 'STARTER' | 'PRO' | 'ENTERPRISE') {
  const name = SAAS_PLANS[plan].name;
  return {
    headline: `Your ${name} plan has not started yet`,
    message: [
      `You opened checkout for ${name}, but we have not received a payment, so your workspace is still on Free.`,
      'Many banks ask you to approve the payment in their app or with a code. If that step failed or timed out, try again and approve it, or use another card.',
      'If the plan is not for you, ask within 14 days of paying and you get all your money back.',
    ].join('\n\n'),
    note: `Did you pay already, or is something not working? Reply to this email or write to ${SUPPORT_EMAIL}. This is the only reminder we send about it.`,
    label: `Finish getting ${name}`, path: `/settings/billing?checkout=${plan.toLowerCase()}&again=1`,
  };
}

/** The line under the Monday summary for someone on Free, so active people hear about Starter once a week. */
export const DIGEST_PLAN_NOTE = `On Starter you get ${SAAS_PLANS.STARTER.monthlyClipLimit} clips a month, all in full HD with no watermark, and new streams on your channel are clipped for you. It is $${SAAS_PLANS.STARTER.priceMonthlyUsd} a month, under Billing in your settings.`;

export const TIPS_FOOTER = 'You get this because Tips and weekly summary is on in your settings.';

/** Monday (UTC) of the week a date is in, as YYYY-MM-DD. */
export function weekKey(date: Date) {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

/** The win-back email's words: about the clips still waiting, or a nudge to paste a stream when none are. */
export function winbackEmail(waiting: number): { headline: string; message: string; label: string; path: string; image?: EmailImage } {
  return waiting
    ? {
      headline: `You have ${waiting} ${waiting === 1 ? 'clip' : 'clips'} waiting`, label: 'Review clips', path: '/approvals',
      message: 'They are finished and only need your yes or no. Keep the ones you like and leave the rest.',
    }
    : {
      headline: 'Made a new video lately?', label: 'Paste a link', path: '/dashboard', image: 'clips2',
      message: 'Paste the link and we find the moments worth posting. Your account and settings are as you left them. This is the only reminder we send.',
    };
}

/** The Monday summary's numbers as a short list; only what happened, so a quiet row never says 0. */
export function digestStats(n: DigestNumbers): EmailStat[] {
  return [
    { label: 'Clips made', value: String(n.made) },
    ...(n.approved ? [{ label: 'Approved', value: String(n.approved) }] : []),
    ...(n.posted ? [{ label: 'Posts published', value: String(n.posted) }] : []),
    ...(n.waiting ? [{ label: 'Waiting for your review', value: String(n.waiting) }] : []),
    ...(n.clipLimit > 0 ? [{ label: 'Clips used this month', value: `${n.clipsUsed} of ${n.clipLimit}` }] : []),
  ];
}

/** The Monday summary's headline and button. */
export function digestEmail(made: number, waiting: number) {
  return {
    headline: `Your week: ${made} ${made === 1 ? 'clip' : 'clips'} made`,
    statsIntro: waiting ? 'The newest ones still need your yes or no.' : 'Everything is reviewed. Nothing is waiting for you.',
    ...(waiting ? { label: 'Review waiting clips', path: '/approvals' } : { label: 'Open Clip Network', path: '/dashboard' }),
  };
}

export interface DigestNumbers { made: number; approved: number; posted: number; waiting: number; clipsUsed: number; clipLimit: number }

/** The summary's text, or null when the week had nothing to report. */
export function digestMessage(n: DigestNumbers): string | null {
  if (n.made + n.approved + n.posted === 0) return null;
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
  const parts = [`${plural(n.made, 'clip')} made`, `${n.approved} approved`, `${plural(n.posted, 'post')} published`];
  const waiting = n.waiting ? ` ${plural(n.waiting, 'clip')} ${n.waiting === 1 ? 'is' : 'are'} waiting for your review.` : '';
  const plan = n.clipLimit > 0 ? ` ${n.clipsUsed} of ${n.clipLimit} clips used this month.` : '';
  return `Last week: ${parts.join(', ')}.${waiting}${plan}`;
}

type Send = typeof sendTransactionalEmail;

interface Owner {
  userId: string; email: string; name: string; createdAt: Date; workspaceId: string; workspaceName: string;
  autopilot: boolean; automation: boolean; free: boolean; clipsUsed: number; clipLimit: number;
}

/** Whether the person left "Tips and weekly summary" on (on unless they turned it off). */
export function wantsTips(prefsJson: string) {
  try {
    const prefs = NotificationPreferencesSchema.safeParse(JSON.parse(prefsJson || '{}'));
    return prefs.success ? prefs.data.tips : true;
  } catch {
    return true;
  }
}

async function owners(prisma: PrismaClient, where: Prisma.UserWhereInput, take: number, now = new Date()): Promise<Owner[]> {
  const users = await prisma.user.findMany({
    where: { ...where, status: 'ACTIVE', emailVerifiedAt: { not: null }, deletionScheduledAt: null },
    select: {
      id: true, email: true, name: true, createdAt: true, notificationPrefsJson: true,
      memberships: {
        where: { role: 'OWNER' }, take: 1,
        select: { workspace: { select: { id: true, name: true, autoApproveAfterHours: true, clipsUsedThisPeriod: true, monthlyClipLimit: true, planTier: true, createdAt: true, subscriptionStatus: true } } },
      },
    },
    orderBy: { createdAt: 'asc' },
    take,
  });
  return users.flatMap((u) => {
    const ws = u.memberships[0]?.workspace;
    if (!ws || !wantsTips(u.notificationPrefsJson)) return [];
    return [{
      userId: u.id, email: u.email, name: u.name, createdAt: u.createdAt, workspaceId: ws.id, workspaceName: ws.name,
      autopilot: ws.autoApproveAfterHours !== null, automation: ws.subscriptionStatus !== 'CANCELLED' && planFor(ws, now).watching, free: ws.planTier === 'FREE', clipsUsed: ws.clipsUsedThisPeriod,
      clipLimit: ws.monthlyClipLimit || (SAAS_PLANS[ws.planTier as PlanTier] ?? SAAS_PLANS.FREE).monthlyClipLimit,
    }];
  });
}

/** The paid plan a CHECKOUT_STARTED event was for, or null. */
function checkoutPlan(metadataJson: string) {
  try {
    const { planTier } = JSON.parse(metadataJson) as { planTier?: unknown };
    return planTier === 'STARTER' || planTier === 'PRO' || planTier === 'ENTERPRISE' ? planTier : null;
  } catch {
    return null;
  }
}

/** Claims the key for this person; false when it was already sent (or another worker took it). */
async function claim(prisma: PrismaClient, userId: string, key: string) {
  try {
    await prisma.lifecycleEmail.create({ data: { userId, key } });
    return true;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return false;
    throw error;
  }
}

export async function runLifecycleEmails(prisma: PrismaClient, now = new Date(), send: Send = sendTransactionalEmail) {
  const appUrl = (process.env['PUBLIC_APP_URL'] ?? '').replace(/\/$/, '');
  if (!appUrl || (send === sendTransactionalEmail && !isLiveEmailConfigured())) return { nudges: 0, digests: 0, winbacks: 0, checkouts: 0 };
  const result = { nudges: 0, digests: 0, winbacks: 0, checkouts: 0 };
  const deliver = async (owner: Owner, key: string, headline: string, message: string, label: string, path: string, extra: { progress?: { step: number; label: string }; image?: EmailImage | undefined; stats?: EmailStat[]; statsIntro?: string; showWaiting?: boolean; replyTo?: string; note?: string } = {}) => {
    if (!(await claim(prisma, owner.userId, key))) return false;
    // Their own waiting clips when they have some; a failure here must not stop the email.
    const clips: EmailClip[] = extra.showWaiting ? await emailClips(prisma, owner.workspaceId, { waiting: true }).catch(() => []) : [];
    const stop = unsubscribeUrl(owner.userId);
    const sent = await send({
      to: owner.email, kind: 'ACTIVITY', recipientName: owner.name, workspaceName: owner.workspaceName,
      headline, message, footnote: TIPS_FOOTER, actionLabel: label, actionUrl: `${appUrl}${path}`,
      ...(extra.progress ? { progressStep: extra.progress.step, progressTotal: 3, progressLabel: extra.progress.label } : {}),
      ...(extra.image ? { image: extra.image } : {}),
      ...(extra.stats ? { stats: extra.stats } : {}),
      ...(extra.statsIntro ? { statsIntro: extra.statsIntro } : {}),
      ...(clips.length ? { clips } : {}),
      ...(extra.note ? { note: extra.note } : {}),
      ...(extra.replyTo ? { replyTo: extra.replyTo } : {}),
      ...(stop ? { unsubscribeUrl: stop } : {}),
    }).catch(() => ({ delivered: false }));
    return sent.delivered;
  };

  // Onboarding nudges: accounts between one hour and twelve days old.
  const fresh = await owners(prisma, { createdAt: { gte: new Date(now.getTime() - 12 * DAY), lte: new Date(now.getTime() - HOUR) } }, 500, now);
  for (const owner of fresh) {
    const [recordings, clipsReady, watchedChannels] = await Promise.all([
      prisma.channelVideo.count({ where: { workspaceId: owner.workspaceId } }),
      prisma.clipJob.count({ where: { workspaceId: owner.workspaceId, executionStatus: 'COMPLETED' } }),
      prisma.creatorAccount.count({ where: { workspaceId: owner.workspaceId, watchNewRecordings: true } }),
    ]);
    const key = nextNudge({ ageMs: now.getTime() - owner.createdAt.getTime(), recordings, clipsReady, watchedChannels, autopilot: owner.autopilot, automation: owner.automation });
    if (!key) continue;
    const nudge = NUDGES[key];
    if (await deliver(owner, key, nudge.headline, nudge.message, nudge.label, nudge.path, { progress: { step: nudge.step, label: nudge.stepLabel }, image: nudge.image })) result.nudges += 1;
  }

  // Checkout opened over an hour ago, and still no plan. Older than a day is left alone: the moment has passed.
  const opened = await prisma.conversionEvent.findMany({
    where: { eventName: 'CHECKOUT_STARTED', workspaceId: { not: null }, createdAt: { gte: new Date(now.getTime() - DAY) },
      workspace: { planTier: 'FREE' } },
    orderBy: { createdAt: 'desc' }, take: 500, select: { workspaceId: true, metadataJson: true, createdAt: true },
  });
  const lastCheckout = new Map<string, (typeof opened)[number]>();
  for (const event of opened) if (!lastCheckout.has(event.workspaceId!)) lastCheckout.set(event.workspaceId!, event);
  for (const [workspaceId, event] of lastCheckout) if (now.getTime() - event.createdAt.getTime() < HOUR) lastCheckout.delete(workspaceId);
  const buyers = lastCheckout.size
    ? await owners(prisma, { memberships: { some: { role: 'OWNER', workspaceId: { in: [...lastCheckout.keys()] } } } }, 500, now) : [];
  for (const owner of buyers) {
    const event = lastCheckout.get(owner.workspaceId);
    const plan = event && checkoutPlan(event.metadataJson);
    if (!plan) continue;
    // Paid and back on Free within the day (a refund): that checkout was finished.
    if (await prisma.conversionEvent.count({ where: { workspaceId: owner.workspaceId, eventName: 'SUBSCRIPTION_ACTIVATED', createdAt: { gte: event.createdAt } } })) continue;
    const copy = unfinishedCheckoutEmail(plan);
    if (await deliver(owner, 'checkout-unfinished', copy.headline, copy.message, copy.label, copy.path, { note: copy.note, replyTo: SUPPORT_EMAIL })) result.checkouts += 1;
  }

  // Monday summary, from 09:00 UTC, for the week that just ended.
  if (now.getUTCDay() === 1 && now.getUTCHours() >= 9) {
    const since = new Date(now.getTime() - 7 * DAY);
    const key = `digest:${weekKey(now)}`;
    const active = await prisma.clipJob.groupBy({ by: ['workspaceId'], where: { completedAt: { gte: since } }, _count: { _all: true } });
    const activeIds = active.map((row) => row.workspaceId);
    const people = activeIds.length
      ? await owners(prisma, { memberships: { some: { role: 'OWNER', workspaceId: { in: activeIds } } } }, 2000)
      : [];
    for (const owner of people) {
      const [made, approved, posted, waiting] = await Promise.all([
        prisma.clipJob.count({ where: { workspaceId: owner.workspaceId, completedAt: { gte: since } } }),
        prisma.clipJob.count({ where: { workspaceId: owner.workspaceId, approvedAt: { gte: since } } }),
        prisma.publishPost.count({ where: { workspaceId: owner.workspaceId, status: { in: ['PUBLISHED_LIVE', 'PUBLISHED_SANDBOX'] }, publishedAt: { gte: since } } }),
        prisma.clipJob.count({ where: { workspaceId: owner.workspaceId, executionStatus: 'COMPLETED', approvalStatus: { in: ['AWAITING_APPROVAL', 'NEEDS_REVIEW'] } } }),
      ]);
      const numbers = { made, approved, posted, waiting, clipsUsed: owner.clipsUsed, clipLimit: owner.clipLimit };
      const message = digestMessage(numbers);
      if (!message) continue;
      const copy = digestEmail(made, waiting);
      if (await deliver(owner, key, copy.headline, message, copy.label, copy.path, { stats: digestStats(numbers), statsIntro: copy.statsIntro, showWaiting: waiting > 0, ...(owner.free ? { note: DIGEST_PLAN_NOTE } : {}) })) result.digests += 1;
    }
  }

  // Win-back: accounts older than 14 days with no sign-in and no clip made in the last 14 days. Once ever.
  const quietSince = new Date(now.getTime() - 14 * DAY);
  const quiet = await owners(prisma, {
    createdAt: { lte: quietSince },
    sessions: { none: { createdAt: { gte: quietSince } } },
    memberships: { some: { role: 'OWNER', workspace: { clips: { none: { createdAt: { gte: quietSince } } } } } },
  }, 200);
  for (const owner of quiet) {
    const waiting = await prisma.clipJob.count({ where: { workspaceId: owner.workspaceId, executionStatus: 'COMPLETED', approvalStatus: { in: ['AWAITING_APPROVAL', 'NEEDS_REVIEW'] } } });
    const copy = winbackEmail(waiting);
    if (await deliver(owner, 'winback', copy.headline, copy.message, copy.label, copy.path, { image: copy.image, showWaiting: waiting > 0 })) result.winbacks += 1;
  }
  return result;
}
