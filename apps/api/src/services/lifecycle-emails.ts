import { Prisma, type PrismaClient } from '@prisma/client';
import { NotificationPreferencesSchema, SAAS_PLANS, type PlanTier } from '@clip-network/shared';
import { isLiveEmailConfigured, sendTransactionalEmail, type EmailImage } from '../integrations/email.js';

/**
 * Lifecycle emails (docs/FUNNEL_PLAN.md, phase 3), each sent at most once per person and key (LifecycleEmail):
 *
 * - Onboarding nudges, only while the step is still not done: no recording an hour after sign-up; a clip but no
 *   watched channel on days 2-7; a watched channel but Autopilot off on days 5-12.
 * - A Monday summary of the past week for workspaces that had activity.
 * - One win-back email after 14 days with no sign-in and no clips made, never repeated.
 *
 * Only to workspace owners with a verified address who left "Tips and weekly summary" on (settings).
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type NudgeKey = 'nudge-replay' | 'nudge-autoclip' | 'nudge-autopilot';

export interface NudgeState {
  ageMs: number;
  recordings: number;
  clipsReady: number;
  watchedChannels: number;
  autopilot: boolean;
}

/** The one onboarding nudge due for this state, or null. Pure, so the rules are tested on their own. */
export function nextNudge(state: NudgeState): NudgeKey | null {
  const { ageMs } = state;
  if (ageMs >= HOUR && ageMs <= 2 * DAY && state.recordings === 0) return 'nudge-replay';
  if (ageMs >= 2 * DAY && ageMs <= 7 * DAY && state.clipsReady > 0 && state.watchedChannels === 0) return 'nudge-autoclip';
  if (ageMs >= 5 * DAY && ageMs <= 12 * DAY && state.watchedChannels > 0 && !state.autopilot) return 'nudge-autopilot';
  return null;
}

export const NUDGES: Record<NudgeKey, { headline: string; message: string; label: string; path: string; step: number; stepLabel: string; image?: EmailImage }> = {
  'nudge-replay': {
    headline: 'Get your first clip in a few minutes',
    message: 'Paste a link to one past stream or video. Clip Network finds the best moment and makes that clip first, captioned and ready to post.',
    label: 'Paste a stream', path: '/onboarding', step: 1, stepLabel: 'your first clip', image: 'paste',
  },
  'nudge-autoclip': {
    headline: 'Let every stream clip itself',
    message: 'You have clips ready. Turn on auto-clip for your channel and each new broadcast is clipped as soon as it is found, without you pasting anything.',
    label: 'Turn on auto-clip', path: '/creators', step: 2, stepLabel: 'clip every stream', image: 'autoClip',
  },
  'nudge-autopilot': {
    headline: 'Let clips that pass every check post themselves',
    message: 'Autopilot approves clips that pass every check if nobody reviewed them within the time you choose. Flagged clips still wait for you.',
    label: 'Set up Autopilot', path: '/settings/workspace', step: 3, stepLabel: 'post on autopilot',
  },
};

export const TIPS_FOOTER = 'You get these because Tips and weekly summary is on. Turn it off in Settings, Notifications.';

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
      headline: 'Your clips are waiting', label: 'Review clips', path: '/approvals',
      message: `${waiting} ${waiting === 1 ? 'clip is' : 'clips are'} still waiting for your review. Approve the good ones and they can be posted today.`,
    }
    : {
      headline: 'Your clips are waiting', label: 'Paste a stream', path: '/dashboard', image: 'paste',
      message: 'Paste your latest stream and the strongest moment is clipped first, in a few minutes. Your account and settings are as you left them.',
    };
}

/** The Monday summary's headline and button. */
export function digestEmail(made: number, waiting: number) {
  return {
    headline: `Your week on Clip Network: ${made} ${made === 1 ? 'clip' : 'clips'}`,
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
  autopilot: boolean; clipsUsed: number; clipLimit: number;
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

async function owners(prisma: PrismaClient, where: Prisma.UserWhereInput, take: number): Promise<Owner[]> {
  const users = await prisma.user.findMany({
    where: { ...where, status: 'ACTIVE', emailVerifiedAt: { not: null }, deletionScheduledAt: null },
    select: {
      id: true, email: true, name: true, createdAt: true, notificationPrefsJson: true,
      memberships: {
        where: { role: 'OWNER' }, take: 1,
        select: { workspace: { select: { id: true, name: true, autoApproveAfterHours: true, clipsUsedThisPeriod: true, monthlyClipLimit: true, planTier: true } } },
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
      autopilot: ws.autoApproveAfterHours !== null, clipsUsed: ws.clipsUsedThisPeriod,
      clipLimit: ws.monthlyClipLimit || (SAAS_PLANS[ws.planTier as PlanTier] ?? SAAS_PLANS.FREE).monthlyClipLimit,
    }];
  });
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
  if (!appUrl || (send === sendTransactionalEmail && !isLiveEmailConfigured())) return { nudges: 0, digests: 0, winbacks: 0 };
  const result = { nudges: 0, digests: 0, winbacks: 0 };
  const deliver = async (owner: Owner, key: string, headline: string, message: string, label: string, path: string, extra: { progress?: { step: number; label: string }; image?: EmailImage | undefined } = {}) => {
    if (!(await claim(prisma, owner.userId, key))) return false;
    const sent = await send({
      to: owner.email, kind: 'ACTIVITY', recipientName: owner.name, workspaceName: owner.workspaceName,
      headline, message, footnote: TIPS_FOOTER, actionLabel: label, actionUrl: `${appUrl}${path}`,
      ...(extra.progress ? { progressStep: extra.progress.step, progressTotal: 3, progressLabel: extra.progress.label } : {}),
      ...(extra.image ? { image: extra.image } : {}),
    }).catch(() => ({ delivered: false }));
    return sent.delivered;
  };

  // Onboarding nudges: accounts between one hour and twelve days old.
  const fresh = await owners(prisma, { createdAt: { gte: new Date(now.getTime() - 12 * DAY), lte: new Date(now.getTime() - HOUR) } }, 500);
  for (const owner of fresh) {
    const [recordings, clipsReady, watchedChannels] = await Promise.all([
      prisma.channelVideo.count({ where: { workspaceId: owner.workspaceId } }),
      prisma.clipJob.count({ where: { workspaceId: owner.workspaceId, executionStatus: 'COMPLETED' } }),
      prisma.creatorAccount.count({ where: { workspaceId: owner.workspaceId, watchNewRecordings: true } }),
    ]);
    const key = nextNudge({ ageMs: now.getTime() - owner.createdAt.getTime(), recordings, clipsReady, watchedChannels, autopilot: owner.autopilot });
    if (!key) continue;
    const nudge = NUDGES[key];
    if (await deliver(owner, key, nudge.headline, nudge.message, nudge.label, nudge.path, { progress: { step: nudge.step, label: nudge.stepLabel }, image: nudge.image })) result.nudges += 1;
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
      const message = digestMessage({ made, approved, posted, waiting, clipsUsed: owner.clipsUsed, clipLimit: owner.clipLimit });
      if (!message) continue;
      const copy = digestEmail(made, waiting);
      if (await deliver(owner, key, copy.headline, message, copy.label, copy.path)) result.digests += 1;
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
    if (await deliver(owner, 'winback', copy.headline, copy.message, copy.label, copy.path, copy.image ? { image: copy.image } : {})) result.winbacks += 1;
  }
  return result;
}
