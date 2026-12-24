import { Prisma, type PrismaClient } from '@prisma/client';
import { NotificationPreferencesSchema, SAAS_PLANS, type NotificationPreferences, type PlanTier, type WorkspaceRole } from '@clip-network/shared';
import { isLiveEmailConfigured, sendTransactionalEmail } from '../integrations/email.js';
import { roleCan } from '../permissions.js';
import { emailClips } from './email-links.js';

/**
 * Notifications are derived from what is already in the database: a pass looks at clips, versions and
 * posts that changed recently and at plan usage, and writes one row per person per event (the dedupe key
 * makes the pass safe to repeat and safe to run in several workers). Everyone who could act sees it in the
 * app; email follows the person's preferences, at most one email per kind per hour (later events in the
 * hour go out together as one summary).
 */

export const NOTIFICATION_KINDS = ['CLIP_NEEDS_REVIEW', 'MOMENTS_READY', 'CLIP_FAILED', 'POST_FAILED', 'PLAN_NEARLY_USED', 'SECURITY'] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** How far back each pass looks for changed clips and posts. Older events were handled by earlier passes. */
export const NOTIFICATION_LOOKBACK_MS = 15 * 60_000;
/**
 * After the passes stopped for a while (no worker running), the next pass looks back to where the last one
 * finished, up to this far. Older events stay unannounced: a day-old failure is better found on its page.
 */
export const NOTIFICATION_CATCH_UP_MS = 24 * 60 * 60_000;
const CURSOR_KEY = 'notifications';
/** One email per person and kind in this window; the rest wait and go out together. */
export const EMAIL_SPACING_MS = 60 * 60_000;
/** Notifications not emailed within this time are never emailed (they stay in the app). */
const EMAIL_GIVE_UP_MS = 24 * 60 * 60_000;
/** Share of the plan that counts as nearly used. */
export const PLAN_WARNING_SHARE = 0.8;

const PREFERENCE: Record<NotificationKind, keyof NotificationPreferences> = {
  CLIP_NEEDS_REVIEW: 'approvals',
  MOMENTS_READY: 'approvals',
  CLIP_FAILED: 'failures',
  POST_FAILED: 'failures',
  PLAN_NEARLY_USED: 'billing',
  SECURITY: 'security',
};

/** Who hears about each kind: the people who can do something about it. */
function audience(kind: NotificationKind, role: WorkspaceRole) {
  switch (kind) {
    case 'CLIP_NEEDS_REVIEW': return roleCan(role, 'clip.review');
    // Picking a moment makes a clip, which takes both rights (the video page shows its buttons to the same people).
    case 'MOMENTS_READY': return roleCan(role, 'clip.review') && roleCan(role, 'clip.edit');
    case 'CLIP_FAILED': return roleCan(role, 'clip.edit');
    case 'POST_FAILED': return roleCan(role, 'post.schedule');
    case 'PLAN_NEARLY_USED': return role === 'OWNER' || role === 'ADMIN';
    case 'SECURITY': return role === 'OWNER' || role === 'ADMIN';
  }
}

/** A moment someone can still turn into a clip, as the video's page lists them. */
const PICKABLE = { clipId: null, clipDataJson: { not: null } };
const moments = (count: number) => `${count} ${count === 1 ? 'moment is' : 'moments are'}`;

export interface NotificationEvent {
  workspaceId: string;
  kind: NotificationKind;
  dedupeKey: string;
  title: string;
  body: string;
  link: string;
  /** Only these people (when they are in the workspace), instead of everyone the kind normally reaches. */
  userIds?: string[];
  /** Everyone in the workspace, whatever their role. */
  everyone?: boolean;
}

/** Audit entries that become security notifications. */
const SECURITY_ACTIONS = [
  'PASSWORD_CHANGED', 'PASSWORD_RESET', 'ACCOUNT_DELETION_REQUESTED', 'WORKSPACE_DELETION_REQUESTED', 'API_KEY_CREATED',
  'API_KEY_REVOKED', 'WORKSPACE_MEMBER_INVITED', 'WORKSPACE_MEMBER_ROLE_UPDATED', 'WORKSPACE_MEMBER_REMOVED',
] as const;

const longDay = (iso: unknown) => (typeof iso === 'string' ? new Date(iso).toUTCString().slice(5, 16) : 'the date shown in the app');

/** Security events from the audit log: who they are for and what to say. */
async function securityEvents(prisma: PrismaClient, since: Date): Promise<NotificationEvent[]> {
  const rows = await prisma.auditLog.findMany({
    where: { action: { in: [...SECURITY_ACTIONS] }, createdAt: { gte: since } },
    select: { id: true, action: true, entityId: true, details: true, workspaceId: true, userId: true, createdAt: true },
    take: 500,
  });
  if (!rows.length) return [];
  /** A deletion request is live only if nothing cancelled it afterwards (a later request is its own event). */
  const cancelledLater = async (row: (typeof rows)[number], cancelAction: string) => Boolean(await prisma.auditLog.count({
    where: { action: cancelAction, entityId: row.entityId, createdAt: { gt: row.createdAt } },
  }));
  const actorIds = [...new Set(rows.map((row) => row.userId).filter((id): id is string => Boolean(id)))];
  const actors = new Map((await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } }))
    .map((user) => [user.id, user.name]));
  const events: NotificationEvent[] = [];
  for (const row of rows) {
    let details: Record<string, unknown> = {};
    try { details = JSON.parse(row.details) as Record<string, unknown>; } catch { /* keep empty */ }
    const by = row.userId ? actors.get(row.userId) ?? 'Someone' : 'Someone';
    const base = { kind: 'SECURITY' as const, dedupeKey: `security:${row.id}` };
    // Personal events reach the person in a workspace they belong to (the one it happened in, else their first).
    const personal = async (userId: string) => row.workspaceId ?? (await prisma.workspaceMember.findFirst({
      where: { userId }, orderBy: { createdAt: 'asc' }, select: { workspaceId: true },
    }))?.workspaceId ?? null;
    switch (row.action) {
      case 'PASSWORD_CHANGED':
      case 'PASSWORD_RESET': {
        const workspaceId = await personal(row.entityId);
        if (workspaceId) events.push({ ...base, workspaceId, userIds: [row.entityId], link: '/settings/profile',
          title: row.action === 'PASSWORD_RESET' ? 'Your password was reset' : 'Your password was changed',
          body: 'You were signed out on your other devices. If this was not you, reset your password now and contact support.' });
        break;
      }
      case 'ACCOUNT_DELETION_REQUESTED': {
        // A request already cancelled (signed in again) warns nobody.
        const pending = !await cancelledLater(row, 'ACCOUNT_DELETION_CANCELLED') &&
          await prisma.user.count({ where: { id: row.entityId, deletionScheduledAt: { not: null } } });
        const workspaceId = pending ? await personal(row.entityId) : null;
        if (workspaceId) events.push({ ...base, workspaceId, userIds: [row.entityId], link: '/login',
          title: 'Your account will be deleted',
          body: `Your Clip Network account will be deleted on ${longDay(details['deleteOn'])}. Sign in before then to keep it.` });
        break;
      }
      case 'WORKSPACE_DELETION_REQUESTED':
        // A request an owner already cancelled warns nobody.
        if (row.workspaceId && !await cancelledLater(row, 'WORKSPACE_DELETION_CANCELLED') &&
          await prisma.workspace.count({ where: { id: row.workspaceId, deletionScheduledAt: { not: null } } })) events.push({ ...base, workspaceId: row.workspaceId, everyone: true, link: '/settings/workspace',
          title: 'This workspace will be deleted',
          body: `${by} asked to delete the workspace on ${longDay(details['deleteOn'])}. An owner can cancel until then.` });
        break;
      case 'API_KEY_CREATED':
      case 'API_KEY_REVOKED':
        if (row.workspaceId) events.push({ ...base, workspaceId: row.workspaceId, link: '/settings/api-keys',
          title: row.action === 'API_KEY_CREATED' ? 'A developer key was created' : 'A developer key was turned off',
          body: `${by} ${row.action === 'API_KEY_CREATED' ? `created the key "${String(details['name'] ?? '')}"` : 'turned off a key'}.` });
        break;
      default:
        if (row.workspaceId) events.push({ ...base, workspaceId: row.workspaceId, link: '/settings/team',
          title: 'Your team changed',
          body: row.action === 'WORKSPACE_MEMBER_INVITED' ? `${by} invited ${String(details['email'] ?? 'someone')} as ${String(details['role'] ?? 'a member').toLowerCase()}.`
            : row.action === 'WORKSPACE_MEMBER_ROLE_UPDATED' ? `${by} changed a teammate's role to ${String(details['role'] ?? '').toLowerCase()}.`
              : `${by} removed someone from the workspace.` });
    }
  }
  return events;
}

/**
 * At most `max` characters, cut between whole characters: `slice` on a title full of emoji can split one in two,
 * and the half left over (a lone surrogate) makes Postgres refuse the notification.
 */
export function short(text: string, max = 120) {
  const characters = Array.from(text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, ''));
  return characters.length > max ? `${characters.slice(0, max - 1).join('')}…` : characters.join('');
}

const PLATFORM_NAMES: Record<string, string> = {
  YOUTUBE_SHORTS: 'YouTube Shorts', TIKTOK: 'TikTok', INSTAGRAM_REELS: 'Instagram Reels', FACEBOOK_REELS: 'Facebook Reels', X: 'X',
};

/**
 * The page a recording opens on: a pasted link or an upload has its own progress page; a recording found on a
 * channel, or any with moments to pick, opens where those are picked (the same rule as recordingHref in the web app).
 */
function recordingPath(video: { id: string; detectionSource: string; _count: { clips?: number; highlights?: number } }) {
  return ['UPLOAD', 'PASTED_REPLAY'].includes(video.detectionSource) && !video._count.highlights ? `/replays/${video.id}` : `/clips/new/video/${video.id}`;
}

/** Events that happened in the look-back window, plus plans that are nearly used up this period. */
export async function collectEvents(
  prisma: PrismaClient, now = new Date(), since = new Date(now.getTime() - NOTIFICATION_LOOKBACK_MS),
): Promise<NotificationEvent[]> {
  const [review, failedClips, failedVersions, failedPosts, workspaces, recordings, finishedStreams, withMoments] = await Promise.all([
    prisma.clipJob.findMany({
      // A clip with a new version on the way is not asked about until that version is ready.
      where: {
        approvalStatus: 'AWAITING_APPROVAL', executionStatus: 'COMPLETED', updatedAt: { gte: since },
        versions: { none: { renderStatus: { in: ['QUEUED', 'RUNNING'] } } },
      },
      select: { id: true, workspaceId: true, title: true, currentVersion: true, sourceVideoId: true }, take: 500,
    }),
    prisma.clipJob.findMany({
      where: { executionStatus: 'FAILED', updatedAt: { gte: since } },
      select: { id: true, workspaceId: true, title: true, renderAttempts: true, errorMessage: true }, take: 500,
    }),
    prisma.clipVersion.findMany({
      where: { renderStatus: 'FAILED', updatedAt: { gte: since } },
      select: { id: true, workspaceId: true, clipId: true, version: true, errorMessage: true, clip: { select: { title: true } } }, take: 500,
    }),
    prisma.publishPost.findMany({
      where: { status: 'FAILED', updatedAt: { gte: since } },
      select: {
        id: true, workspaceId: true, clipJobId: true, platform: true, errorMessage: true,
        clipJob: { select: { title: true } },
        _count: { select: { attempts: { where: { outcome: { in: ['FAILED', 'UNCONFIRMED'] } } } } },
      },
      take: 500,
    }),
    prisma.workspace.findMany({
      where: { OR: [{ clipsUsedThisPeriod: { gt: 0 } }, { analysisSecondsUsed: { gt: 0 } }] },
      select: { id: true, planTier: true, monthlyClipLimit: true, clipsUsedThisPeriod: true, analysisSecondsUsed: true, periodResetAt: true },
    }),
    // Recordings whose first clip just finished: one alert for the whole recording, not one per clip.
    prisma.channelVideo.findMany({
      where: { firstClipReadyAt: { gte: since } },
      select: { id: true, workspaceId: true, title: true, detectionSource: true, detectionStatus: true, liveClipping: true, _count: { select: { clips: true } } }, take: 500,
    }),
    // Broadcasts clipped while live that are now finished (the final pass on the replay is done): one summary each.
    // Only recent ones, so the query stays small; the dedupe key keeps it to one alert.
    prisma.channelVideo.findMany({
      where: { liveClipping: true, detectionStatus: { in: ['CLIPPED', 'NEEDS_REVIEW', 'MOMENTS_READY'] }, liveStartedAt: { gte: new Date(Date.now() - 3 * 86_400_000) } },
      select: { id: true, workspaceId: true, title: true, detectionSource: true, durationSec: true, _count: { select: { clips: true, highlights: { where: PICKABLE } } } }, take: 500,
    }),
    // Recordings whose moments were just found and wait for someone to pick from. Without this nobody is told, since
    // no clip exists yet. Streams clipped live are left out: their summary above says it.
    prisma.channelVideo.findMany({
      where: { detectionStatus: 'MOMENTS_READY', analysisFinishedAt: { gte: since }, liveClipping: false, highlights: { some: PICKABLE } },
      select: { id: true, workspaceId: true, title: true, detectionSource: true, _count: { select: { highlights: { where: PICKABLE } } } }, take: 500,
    }),
  ]);

  const events: NotificationEvent[] = await securityEvents(prisma, since);
  for (const video of recordings) {
    const count = video._count.clips;
    // Clipped while still live: the same single alert, saying more clips follow while the stream runs.
    const live = video.liveClipping && (video.detectionStatus === 'LIVE' || video.detectionStatus === 'FINALIZING');
    events.push({
      workspaceId: video.workspaceId, kind: 'CLIP_NEEDS_REVIEW', dedupeKey: `recording-ready:${video.id}`,
      title: live
        ? 'Your first clip from the live stream is ready'
        : count === 1 ? 'A clip from your recording is ready' : `${count} clips from your recording are ready`,
      body: short(live
        ? `${video.title}. More clips follow while you stream, and the rest once the stream ends.`
        : `${video.title}. The strongest one is first; the rest follow as they finish.`), link: recordingPath(video),
    });
  }
  for (const video of finishedStreams) {
    const count = video._count.clips;
    const hours = Math.floor(video.durationSec / 3600);
    const minutes = Math.round((video.durationSec % 3600) / 60);
    const length = video.durationSec > 0 ? ` (${hours ? `${hours} h ` : ''}${minutes} min)` : '';
    events.push({
      workspaceId: video.workspaceId, kind: 'CLIP_NEEDS_REVIEW', dedupeKey: `stream-summary:${video.id}`,
      title: count ? `Your stream is wrapped up: ${count} ${count === 1 ? 'clip' : 'clips'} in all` : 'Your stream is wrapped up',
      body: short(`${video.title}${length}. ${video._count.highlights
        ? `${moments(video._count.highlights)} ready to pick.` : 'Clips made live and from the replay are together on the recording\'s page.'}`),
      link: recordingPath(video),
    });
  }
  for (const video of withMoments) {
    events.push({
      workspaceId: video.workspaceId, kind: 'MOMENTS_READY', dedupeKey: `moments-ready:${video.id}`,
      title: `${moments(video._count.highlights)} ready to pick`,
      body: short(`${video.title}. Watch them best first and choose which become clips.`), link: recordingPath(video),
    });
  }
  // A recording's first versions are covered by its recording alert (now or earlier); edited versions still get their own.
  const recordingKeys = [...new Set(review.flatMap((clip) => (clip.sourceVideoId ? [`recording-ready:${clip.sourceVideoId}`] : [])))];
  const announced = new Set([
    ...recordings.map((video) => video.id),
    ...(recordingKeys.length ? await prisma.notification.findMany({
      where: { dedupeKey: { in: recordingKeys } }, select: { dedupeKey: true }, distinct: ['dedupeKey'],
    }) : []).map((row) => row.dedupeKey.slice('recording-ready:'.length)),
  ]);
  for (const clip of review) {
    if (clip.sourceVideoId && clip.currentVersion <= 1 && announced.has(clip.sourceVideoId)) continue;
    events.push({
      workspaceId: clip.workspaceId, kind: 'CLIP_NEEDS_REVIEW', dedupeKey: `clip-review:${clip.id}:v${clip.currentVersion}`,
      title: 'A clip is waiting for your approval', body: short(clip.title), link: `/clips/${clip.id}`,
    });
  }
  for (const clip of failedClips) {
    events.push({
      workspaceId: clip.workspaceId, kind: 'CLIP_FAILED', dedupeKey: `clip-failed:${clip.id}:${clip.renderAttempts}`,
      title: 'A clip could not be made', body: short(`${clip.title}. ${clip.errorMessage ?? ''}`.trim()), link: `/clips/${clip.id}`,
    });
  }
  for (const version of failedVersions) {
    events.push({
      workspaceId: version.workspaceId, kind: 'CLIP_FAILED', dedupeKey: `version-failed:${version.id}`,
      title: `Version ${version.version} of a clip could not be made`,
      body: short(`${version.clip.title}. ${version.errorMessage ?? ''}`.trim()), link: `/clips/${version.clipId}`,
    });
  }
  for (const post of failedPosts) {
    const platform = PLATFORM_NAMES[post.platform] ?? post.platform;
    events.push({
      workspaceId: post.workspaceId, kind: 'POST_FAILED', dedupeKey: `post-failed:${post.id}:${post._count.attempts}`,
      title: `A post to ${platform} did not go out`,
      body: short(`${post.clipJob.title}. ${post.errorMessage ?? ''}`.trim()), link: `/clips/${post.clipJobId}`,
    });
  }
  for (const workspace of workspaces) {
    const period = workspace.periodResetAt.toISOString().slice(0, 10);
    // All of it used: its own alert (the 80% one may have gone out already), with the date clips come back.
    if (workspace.monthlyClipLimit > 0 && workspace.clipsUsedThisPeriod >= workspace.monthlyClipLimit) {
      const next = new Date(Date.UTC(workspace.periodResetAt.getUTCFullYear(), workspace.periodResetAt.getUTCMonth() + 1, 1));
      events.push({
        workspaceId: workspace.id, kind: 'PLAN_NEARLY_USED', dedupeKey: `plan-clips-full:${period}`,
        title: 'You have used all your clips this month',
        body: `All ${workspace.monthlyClipLimit} clips are used. New clips start again on ${next.toUTCString().slice(5, 16)}, or upgrade to keep clipping now.`,
        link: '/settings/billing',
      });
    }
    if (workspace.monthlyClipLimit > 0 && workspace.clipsUsedThisPeriod >= PLAN_WARNING_SHARE * workspace.monthlyClipLimit) {
      events.push({
        workspaceId: workspace.id, kind: 'PLAN_NEARLY_USED', dedupeKey: `plan-clips:${period}`,
        title: 'Your plan is nearly used up',
        body: `${workspace.clipsUsedThisPeriod} of ${workspace.monthlyClipLimit} clips used this month. New clips stop at the limit.`,
        link: '/settings/billing',
      });
    }
    const hours = (SAAS_PLANS[workspace.planTier as PlanTier] ?? SAAS_PLANS.FREE).monthlyAnalysisHours;
    if (hours > 0 && workspace.analysisSecondsUsed >= PLAN_WARNING_SHARE * hours * 3600) {
      const used = Math.round((workspace.analysisSecondsUsed / 3600) * 10) / 10;
      events.push({
        workspaceId: workspace.id, kind: 'PLAN_NEARLY_USED', dedupeKey: `plan-hours:${period}`,
        title: 'Your recording hours are nearly used up',
        body: `${used} of ${hours} hours of recordings checked this month. New recordings wait once the hours run out.`,
        link: '/settings/billing',
      });
    }
  }
  return events;
}

/** Writes each event once for everyone who should hear about it. Returns how many notifications were new. */
export async function recordEvents(prisma: PrismaClient, events: readonly NotificationEvent[]) {
  if (!events.length) return 0;
  const workspaceIds = [...new Set(events.map((event) => event.workspaceId))];
  const members = await prisma.workspaceMember.findMany({
    where: { workspaceId: { in: workspaceIds }, user: { status: 'ACTIVE' } },
    select: { workspaceId: true, userId: true, role: true },
  });
  const existing = new Set((await prisma.notification.findMany({
    where: { workspaceId: { in: workspaceIds }, dedupeKey: { in: [...new Set(events.map((event) => event.dedupeKey))] } },
    select: { userId: true, dedupeKey: true },
  })).map((row) => `${row.userId}|${row.dedupeKey}`));
  let created = 0;
  for (const event of events) {
    for (const member of members) {
      if (member.workspaceId !== event.workspaceId) continue;
      // "Everyone" means the agency's team: a client sees only its campaigns' clips, not workspace notices.
      const reached = event.userIds
        ? event.userIds.includes(member.userId)
        : (event.everyone && member.role !== 'CLIENT') || audience(event.kind, member.role as WorkspaceRole);
      if (!reached) continue;
      if (existing.has(`${member.userId}|${event.dedupeKey}`)) continue;
      try {
        await prisma.notification.create({
          data: {
            workspaceId: event.workspaceId, userId: member.userId, kind: event.kind,
            title: event.title, body: event.body, link: event.link, dedupeKey: event.dedupeKey,
          },
        });
        created += 1;
      } catch (error) {
        // Another worker wrote the same notification first.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') continue;
        // One notification the database refuses must not cost everyone else theirs: log it and go on.
        console.error('Notification not written', event.kind, event.dedupeKey, error instanceof Error ? error.message.slice(0, 200) : 'unknown');
      }
    }
  }
  return created;
}

const SUMMARY: Record<NotificationKind, (count: number) => string> = {
  CLIP_NEEDS_REVIEW: (count) => `${count} clips are waiting for your approval`,
  MOMENTS_READY: (count) => `${count} recordings have moments ready to pick`,
  CLIP_FAILED: (count) => `${count} clips could not be made`,
  POST_FAILED: (count) => `${count} posts did not go out`,
  PLAN_NEARLY_USED: () => 'Your plan is nearly used up',
  SECURITY: (count) => `${count} security changes in Clip Network`,
};
/** The button when the email is about one thing: it says what opens. */
const SINGLE_ACTION: Record<NotificationKind, string> = {
  CLIP_NEEDS_REVIEW: 'Watch and review', MOMENTS_READY: 'Pick moments', CLIP_FAILED: 'See what happened',
  POST_FAILED: 'See what happened', PLAN_NEARLY_USED: 'See plans', SECURITY: 'Open in Clip Network',
};
const ACTION: Record<NotificationKind, { label: string; path: string }> = {
  CLIP_NEEDS_REVIEW: { label: 'Review clips', path: '/approvals' },
  MOMENTS_READY: { label: 'Pick moments', path: '/sources' },
  // The Needs a fix filter on the clips library, so a summary of failed clips lands on exactly those clips.
  // The classic library ignores the unknown status and shows every clip, so the link never breaks.
  CLIP_FAILED: { label: 'Open clips', path: '/clips?status=fix' },
  POST_FAILED: { label: 'Open publishing', path: '/publishing' },
  PLAN_NEARLY_USED: { label: 'Open billing', path: '/settings/billing' },
  SECURITY: { label: 'Open Clip Network', path: '/settings/profile' },
};

/** The clips a group of review notifications is about: the ones named, or else those of the recording. */
async function clipsOf(prisma: PrismaClient, workspaceId: string, dedupeKeys: readonly string[]) {
  const ids = (prefix: string) => dedupeKeys.flatMap((key) => (key.startsWith(prefix) ? [key.slice(prefix.length).split(':')[0]!] : []));
  const video = [...ids('recording-ready:'), ...ids('stream-summary:')][0];
  return video ? emailClips(prisma, workspaceId, { sourceVideoId: video }) : emailClips(prisma, workspaceId, { clipIds: ids('clip-review:') });
}

type Send = typeof sendTransactionalEmail;

/**
 * Emails waiting notifications. Per person, workspace and kind: nothing if the preference is off, the
 * address is not verified or email is not set up (marked SKIPPED, never pretended); otherwise one email,
 * then nothing more for an hour, after which everything that waited goes out as one summary.
 */
export async function deliverEmails(
  prisma: PrismaClient, now = new Date(), send: Send = sendTransactionalEmail, liveEmail = isLiveEmailConfigured(),
) {
  const pending = await prisma.notification.findMany({
    where: { emailStatus: 'PENDING' },
    orderBy: { createdAt: 'asc' },
    take: 1000,
    select: {
      id: true, userId: true, workspaceId: true, kind: true, title: true, body: true, link: true, createdAt: true, dedupeKey: true,
      user: { select: { email: true, name: true, emailVerifiedAt: true, notificationPrefsJson: true } },
      workspace: { select: { name: true } },
    },
  });
  const skip = (ids: string[]) => prisma.notification.updateMany({ where: { id: { in: ids }, emailStatus: 'PENDING' }, data: { emailStatus: 'SKIPPED' } });
  const groups = new Map<string, typeof pending>();
  for (const row of pending) {
    const key = `${row.userId}|${row.workspaceId}|${row.kind}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const appUrl = (process.env['PUBLIC_APP_URL'] ?? '').trim().replace(/\/$/, '');
  let sent = 0;
  for (const all of groups.values()) {
    const first = all[0]!;
    const kind = first.kind as NotificationKind;
    let prefsJson: unknown = {};
    try { prefsJson = JSON.parse(first.user.notificationPrefsJson || '{}'); } catch { /* defaults below */ }
    const prefs = NotificationPreferencesSchema.safeParse(prefsJson);
    const wanted = prefs.success ? prefs.data[PREFERENCE[kind] ?? 'failures'] : true;
    if (!liveEmail || !wanted || !first.user.emailVerifiedAt || !appUrl) { await skip(all.map((row) => row.id)); continue; }
    const stale = all.filter((row) => now.getTime() - row.createdAt.getTime() > EMAIL_GIVE_UP_MS).map((row) => row.id);
    if (stale.length) await skip(stale);
    const rows = all.filter((row) => !stale.includes(row.id));
    if (!rows.length) continue;
    // Security emails go out one by one, at once: they are rare and someone may need to act now.
    if (kind === 'SECURITY') {
      for (const row of rows) {
        const claimedOne = await prisma.notification.updateMany({ where: { id: row.id, emailStatus: 'PENDING' }, data: { emailStatus: 'SENDING' } });
        if (!claimedOne.count) continue;
        const result = await send({
          to: row.user.email, kind: 'ACTIVITY', recipientName: row.user.name, workspaceName: row.workspace.name,
          headline: row.title, message: row.body, actionLabel: 'Open in Clip Network', actionUrl: `${appUrl}${row.link ?? ACTION.SECURITY.path}`,
        }).catch(() => ({ delivered: false }));
        await prisma.notification.updateMany({
          where: { id: row.id, emailStatus: 'SENDING' },
          data: result.delivered ? { emailStatus: 'SENT', emailedAt: now } : { emailStatus: 'FAILED' },
        });
        if (result.delivered) sent += 1;
      }
      continue;
    }
    const recent = await prisma.notification.findFirst({
      where: { userId: first.userId, workspaceId: first.workspaceId, kind, emailStatus: 'SENT', emailedAt: { gt: new Date(now.getTime() - EMAIL_SPACING_MS) } },
      select: { id: true },
    });
    if (recent) continue;
    const ids = rows.map((row) => row.id);
    // Claim before sending, so two workers never email the same rows.
    const claimed = await prisma.notification.updateMany({ where: { id: { in: ids }, emailStatus: 'PENDING' }, data: { emailStatus: 'SENDING' } });
    if (claimed.count !== ids.length) {
      await prisma.notification.updateMany({ where: { id: { in: ids }, emailStatus: 'SENDING' }, data: { emailStatus: 'PENDING' } });
      continue;
    }
    const lead = rows[0]!;
    const single = rows.length === 1;
    // The clips themselves say more than any sentence about them. Without pictures the email still goes.
    const clips = kind === 'CLIP_NEEDS_REVIEW'
      ? await clipsOf(prisma, lead.workspaceId, rows.map((row) => row.dedupeKey)).catch(() => []) : [];
    const result = await send({
      to: lead.user.email, kind: 'ACTIVITY', recipientName: lead.user.name, workspaceName: lead.workspace.name,
      headline: single ? lead.title : SUMMARY[kind](rows.length),
      message: single ? lead.body
        : rows.slice(0, 5).map((row) => row.body).join(' · ') + (rows.length > 5 ? ` and ${rows.length - 5} more.` : ''),
      actionLabel: single && lead.link ? SINGLE_ACTION[kind] : ACTION[kind].label,
      actionUrl: `${appUrl}${single && lead.link ? lead.link : ACTION[kind].path}`,
      ...(clips.length ? { clips } : {}),
    }).catch(() => ({ delivered: false }));
    await prisma.notification.updateMany({
      where: { id: { in: ids }, emailStatus: 'SENDING' },
      data: result.delivered ? { emailStatus: 'SENT', emailedAt: now } : { emailStatus: 'FAILED' },
    });
    if (result.delivered) sent += 1;
  }
  return sent;
}

/** One notification pass: record new events, then send what email is due. */
export async function runNotificationPass(prisma: PrismaClient, now = new Date()) {
  const since = await notificationWindowStart(prisma, now);
  const created = await recordEvents(prisma, await collectEvents(prisma, now, since));
  await advanceNotificationCursor(prisma, now);
  const emailed = await deliverEmails(prisma, now);
  return { created, emailed };
}

/**
 * Where this pass starts looking: the usual look-back, or further back to the end of the last pass when
 * passes stopped for longer (worker down), at most NOTIFICATION_CATCH_UP_MS. One minute of overlap covers
 * rows written while the last pass ran; the dedupe keys make the overlap harmless.
 */
export async function notificationWindowStart(prisma: PrismaClient, now = new Date()) {
  const usual = now.getTime() - NOTIFICATION_LOOKBACK_MS;
  const cursor = await prisma.upkeepCursor.findUnique({ where: { key: CURSOR_KEY } });
  if (!cursor) return new Date(usual);
  const fromCursor = Math.max(cursor.at.getTime() - 60_000, now.getTime() - NOTIFICATION_CATCH_UP_MS);
  return new Date(Math.min(usual, fromCursor));
}

/** Records that every event up to `now` was looked at. Never moves back (several workers may run passes). */
async function advanceNotificationCursor(prisma: PrismaClient, now: Date) {
  const moved = await prisma.upkeepCursor.updateMany({ where: { key: CURSOR_KEY, at: { lt: now } }, data: { at: now } });
  if (moved.count) return;
  try {
    await prisma.upkeepCursor.create({ data: { key: CURSOR_KEY, at: now } });
  } catch (error) {
    // Another worker created it first; its time is at least as new as ours or will be updated next pass.
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
  }
}
