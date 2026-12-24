import type { FastifyInstance } from 'fastify';
import type { Prisma, PrismaClient } from '@prisma/client';
import { requireAuth, requireSuperAdmin } from './auth.js';

/**
 * In-app marketing (admin Marketing, In-app messages): messages staff write and show above the app's pages, and
 * the referral card on Home. Every placement records, once per person, that it was seen, clicked and closed, so
 * each message has a funnel: seen, clicked, then the goal it was written for (an upgrade, a first clip, auto-clip).
 *
 * Closing is stored on the server, so a closed message stays closed on every device. Nothing here goes to a
 * third party: the records are the person's own actions inside the app.
 */

type AuditFn = (action: string, entityType: string, entityId: string, details: unknown, workspaceId?: string, userId?: string) => Promise<void>;

/**
 * Who a message reaches: everyone, one plan (FREE, STARTER, PRO, ENTERPRISE), any paid plan, or a stage of the funnel
 * (no finished clip yet, or hit a limit).
 */
export const AUDIENCES = ['EVERYONE', 'FREE', 'STARTER', 'PRO', 'ENTERPRISE', 'PAID', 'NO_CLIP', 'HIT_LIMIT'] as const;
export const GOALS = ['CLICK', 'UPGRADE', 'FIRST_CLIP', 'AUTOCLIP'] as const;
export type Audience = typeof AUDIENCES[number];
export type Goal = typeof GOALS[number];

export const REFERRAL_CARD = 'referral-card';
const announcementPlacement = (id: string) => `announcement:${id}`;
const MESSAGE_MAX = 160;
const LABEL_MAX = 28;
const DAY_MS = 86_400_000;
/** A goal counts when it is reached within this long of first seeing the message. */
export const GOAL_WINDOW_DAYS = 14;

/** Workspaces a message with this audience reaches. */
export function audienceWhere(audience: Audience): Prisma.WorkspaceWhereInput {
  switch (audience) {
    case 'FREE':
    case 'STARTER':
    case 'PRO':
    case 'ENTERPRISE':
      return { planTier: audience };
    case 'PAID': return { planTier: { not: 'FREE' } };
    case 'NO_CLIP': return { clips: { none: { executionStatus: 'COMPLETED' } } };
    case 'HIT_LIMIT': return { conversionEvents: { some: { eventName: 'LIMIT_REACHED' } } };
    default: return {};
  }
}

/** An in-app path, never another site: the button opens a page of the app. */
export function cleanPath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const path = value.trim();
  return /^\/(?!\/)[\w\-./?=&%#]*$/.test(path) && !path.includes('..') ? path : null;
}

/** A page of the app (starting with /) or a secure https:// link to another site; anything else is refused. */
export function cleanLink(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const link = value.trim();
  if (!/^https:\/\/\S+$/i.test(link)) return cleanPath(link);
  // A name before the host (https://clipnetwork.io@other.site) makes a link look like it goes somewhere else.
  return link.length <= 200 && URL.canParse(link) && !new URL(link).username ? link : null;
}

interface MessageInput { message: string; actionLabel: string | null; actionPath: string | null; audience: Audience; goal: Goal }

/** Checks a message from the admin form; the error is a sentence for staff. */
export function parseMessage(body: unknown): { ok: true; value: MessageInput } | { ok: false; error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const message = typeof b['message'] === 'string' ? b['message'].trim().replace(/\s+/g, ' ') : '';
  if (!message) return { ok: false, error: 'Write the message.' };
  if (message.length > MESSAGE_MAX) return { ok: false, error: `Keep the message to ${MESSAGE_MAX} characters so it fits on one line.` };
  const label = typeof b['actionLabel'] === 'string' ? b['actionLabel'].trim() : '';
  const rawPath = typeof b['actionPath'] === 'string' ? b['actionPath'].trim() : '';
  if (label.length > LABEL_MAX) return { ok: false, error: `Keep the button to ${LABEL_MAX} characters.` };
  if (Boolean(label) !== Boolean(rawPath)) return { ok: false, error: 'A button needs both its words and the page it opens.' };
  const actionPath = rawPath ? cleanLink(rawPath) : null;
  if (rawPath && !actionPath) return { ok: false, error: 'The button must open a page of the app, starting with /, for example /settings/billing, or a secure https:// link.' };
  const audience = (AUDIENCES as readonly string[]).includes(b['audience'] as string) ? b['audience'] as Audience : null;
  if (!audience) return { ok: false, error: 'Choose who sees the message.' };
  const goal = (GOALS as readonly string[]).includes(b['goal'] as string) ? b['goal'] as Goal : null;
  if (!goal) return { ok: false, error: 'Choose what counts as the message working.' };
  if (goal !== 'CLICK' && !label) return { ok: false, error: 'A message with a goal needs a button that leads to it.' };
  return { ok: true, value: { message, actionLabel: label || null, actionPath, audience, goal } };
}

interface Seen { workspaceId: string; seenAt: Date; clickedAt: Date | null; dismissedAt: Date | null }

/** Seen, clicked, closed and goal reached for one placement's impressions. Pure. */
export function funnelOf(rows: readonly Seen[], goal: Goal, reachedAt: ReadonlyMap<string, Date[]>) {
  const reached = rows.filter((row) => {
    if (goal === 'CLICK') return row.clickedAt !== null;
    const until = row.seenAt.getTime() + GOAL_WINDOW_DAYS * DAY_MS;
    return (reachedAt.get(row.workspaceId) ?? []).some((at) => at.getTime() >= row.seenAt.getTime() && at.getTime() <= until);
  }).length;
  return {
    seen: rows.length,
    clicked: rows.filter((row) => row.clickedAt).length,
    dismissed: rows.filter((row) => row.dismissedAt).length,
    goalReached: reached,
  };
}

/** When each workspace reached a goal, for the workspaces given. */
async function goalTimes(prisma: PrismaClient, goal: Goal, workspaceIds: string[]): Promise<Map<string, Date[]>> {
  const times = new Map<string, Date[]>();
  const add = (id: string | null, at: Date | null) => {
    if (!id || !at) return;
    times.set(id, [...(times.get(id) ?? []), at]);
  };
  for (let i = 0; i < workspaceIds.length; i += 5000) {
    const ids = workspaceIds.slice(i, i + 5000);
    if (goal === 'UPGRADE' || goal === 'AUTOCLIP') {
      const eventName = goal === 'UPGRADE' ? 'SUBSCRIPTION_ACTIVATED' : 'MONITORING_ENABLED';
      const rows = await prisma.conversionEvent.findMany({ where: { eventName, workspaceId: { in: ids } }, select: { workspaceId: true, createdAt: true }, take: 100_000 });
      for (const row of rows) add(row.workspaceId, row.createdAt);
    } else if (goal === 'FIRST_CLIP') {
      // The workspace's first finished clip only: later clips are not what a "make your first clip" message asks for.
      const rows = await prisma.clipJob.groupBy({ by: ['workspaceId'], where: { workspaceId: { in: ids }, completedAt: { not: null } }, _min: { completedAt: true } });
      for (const row of rows) add(row.workspaceId, row._min.completedAt);
    }
  }
  return times;
}

async function impressionsOf(prisma: PrismaClient, placement: string) {
  return prisma.marketingImpression.findMany({
    where: { placement }, select: { workspaceId: true, seenAt: true, clickedAt: true, dismissedAt: true }, take: 200_000,
  });
}

export function registerMarketingRoutes(app: FastifyInstance, prisma: PrismaClient, deps: { logAudit: AuditFn }) {
  /** What the app shows this person now: the newest live message for them they have not acted on, and whether they closed the referral card. */
  app.get('/api/v1/marketing/placements', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const [live, closed] = await Promise.all([
      prisma.announcement.findMany({ where: { status: 'LIVE' }, orderBy: { startedAt: 'desc' }, take: 10 }),
      prisma.marketingImpression.findMany({
        where: { userId: ctx.userId, OR: [{ dismissedAt: { not: null } }, { clickedAt: { not: null } }] },
        select: { placement: true, dismissedAt: true }, take: 1000,
      }),
    ]);
    // A message is done once its person clicked it or closed it; the referral card only once it is closed (copying
    // the link is not a reason to take the offer away).
    const doneSet = new Set(closed.map((row) => row.placement));
    const closedSet = new Set(closed.filter((row) => row.dismissedAt).map((row) => row.placement));
    let announcement: { id: string; message: string; actionLabel: string | null; actionPath: string | null } | null = null;
    for (const row of live) {
      if (doneSet.has(announcementPlacement(row.id))) continue;
      const fits = await prisma.workspace.count({ where: { id: ctx.workspaceId, ...audienceWhere(row.audience as Audience) } });
      if (!fits) continue;
      announcement = { id: row.id, message: row.message, actionLabel: row.actionLabel, actionPath: row.actionPath };
      break;
    }
    return { success: true, data: { announcement, referralCardClosed: closedSet.has(REFERRAL_CARD) } };
  });

  /** Records that this person saw, clicked or closed a placement. The first of each counts; repeats change nothing. */
  app.post('/api/v1/marketing/events', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const body = (request.body ?? {}) as { placement?: unknown; action?: unknown };
    const placement = typeof body.placement === 'string' ? body.placement : '';
    const action = body.action;
    if (action !== 'SEEN' && action !== 'CLICKED' && action !== 'DISMISSED') {
      return reply.status(400).send({ success: false, error: 'Unknown action.' });
    }
    const announcementId = placement.startsWith('announcement:') ? placement.slice('announcement:'.length) : null;
    if (placement !== REFERRAL_CARD && !announcementId) return reply.status(400).send({ success: false, error: 'Unknown placement.' });
    if (announcementId && !(await prisma.announcement.count({ where: { id: announcementId } }))) {
      return reply.status(404).send({ success: false, error: 'That message no longer exists.' });
    }
    const now = new Date();
    const key = { placement_userId: { placement, userId: ctx.userId } };
    const existing = await prisma.marketingImpression.findUnique({ where: key });
    const update = action === 'CLICKED' ? { clickedAt: existing?.clickedAt ?? now } : action === 'DISMISSED' ? { dismissedAt: existing?.dismissedAt ?? now } : {};
    // A click or a close always comes after the placement was seen, so either one also records the sighting.
    await prisma.marketingImpression.upsert({
      where: key,
      create: { placement, userId: ctx.userId, workspaceId: ctx.workspaceId, seenAt: now, ...update },
      update,
    });
    return { success: true, data: { ok: true } };
  });

  /** Every message with its funnel and the referral card's funnel: the In-app messages page. */
  app.get('/api/v1/admin/marketing', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const rows = await prisma.announcement.findMany({ orderBy: { createdAt: 'desc' }, take: 50 });
    const messages = [];
    for (const row of rows) {
      const seen = await impressionsOf(prisma, announcementPlacement(row.id));
      const goal = row.goal as Goal;
      const times = goal === 'CLICK' ? new Map<string, Date[]>() : await goalTimes(prisma, goal, [...new Set(seen.map((s) => s.workspaceId))]);
      messages.push({
        id: row.id, message: row.message, actionLabel: row.actionLabel, actionPath: row.actionPath, audience: row.audience,
        goal, status: row.status, startedAt: row.startedAt, endedAt: row.endedAt, createdAt: row.createdAt,
        funnel: funnelOf(seen, goal, times),
      });
    }
    const reach = Object.fromEntries(await Promise.all(AUDIENCES.map(async (a) =>
      [a, await prisma.workspace.count({ where: { deletionScheduledAt: null, ...audienceWhere(a) } })] as const)));

    // The referral card: seen, link copied or shared, closed, then friends who signed up with the link and friends
    // who made a first clip (which pays both sides). Friends are counted for the workspaces that saw the card.
    const card = await impressionsOf(prisma, REFERRAL_CARD);
    const sharers = [...new Set(card.map((row) => row.workspaceId))];
    let friendsJoined = 0;
    let friendsRewarded = 0;
    for (let i = 0; i < sharers.length; i += 5000) {
      const ids = sharers.slice(i, i + 5000);
      const [joined, rewarded] = await Promise.all([
        prisma.workspace.count({ where: { referredByWorkspaceId: { in: ids } } }),
        prisma.workspace.count({ where: { referredByWorkspaceId: { in: ids }, referralRewardedAt: { not: null } } }),
      ]);
      friendsJoined += joined;
      friendsRewarded += rewarded;
    }
    const cardFunnel = funnelOf(card, 'CLICK', new Map());
    return {
      success: true,
      data: {
        messages, reach, goalWindowDays: GOAL_WINDOW_DAYS,
        referralCard: { seen: cardFunnel.seen, shared: cardFunnel.clicked, dismissed: cardFunnel.dismissed, friendsJoined, friendsRewarded },
      },
    };
  });

  /** A new message, saved as a draft. */
  app.post('/api/v1/admin/marketing/messages', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const parsed = parseMessage(request.body);
    if (!parsed.ok) return reply.status(400).send({ success: false, error: parsed.error });
    const row = await prisma.announcement.create({ data: { ...parsed.value, createdById: ctx.userId } });
    await deps.logAudit('ADMIN_MESSAGE_CREATED', 'Announcement', row.id, { message: row.message, audience: row.audience }, undefined, ctx.userId);
    return reply.status(201).send({ success: true, data: { id: row.id } });
  });

  /**
   * Edits a draft, or moves a message on: DRAFT to LIVE (shows it now), LIVE to ENDED (stops it). A live or ended
   * message keeps its words, so its funnel always describes the message people actually saw.
   */
  app.patch('/api/v1/admin/marketing/messages/:id', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const row = await prisma.announcement.findUnique({ where: { id } });
    if (!row) return reply.status(404).send({ success: false, error: 'That message no longer exists.' });
    const body = (request.body ?? {}) as { status?: unknown };
    if (body.status === 'LIVE' || body.status === 'ENDED') {
      const next = body.status;
      const allowed = (row.status === 'DRAFT' && next === 'LIVE') || (row.status === 'LIVE' && next === 'ENDED');
      if (!allowed) return reply.status(409).send({ success: false, error: next === 'LIVE' ? 'Only a draft can go live.' : 'Only a live message can be ended.' });
      const now = new Date();
      await prisma.announcement.update({ where: { id }, data: next === 'LIVE' ? { status: 'LIVE', startedAt: now } : { status: 'ENDED', endedAt: now } });
      await deps.logAudit(next === 'LIVE' ? 'ADMIN_MESSAGE_LIVE' : 'ADMIN_MESSAGE_ENDED', 'Announcement', id, { message: row.message }, undefined, ctx.userId);
      return { success: true, data: { id, status: next } };
    }
    if (row.status !== 'DRAFT') return reply.status(409).send({ success: false, error: 'Only a draft can be edited. Make a new message instead.' });
    const parsed = parseMessage(request.body);
    if (!parsed.ok) return reply.status(400).send({ success: false, error: parsed.error });
    await prisma.announcement.update({ where: { id }, data: parsed.value });
    await deps.logAudit('ADMIN_MESSAGE_EDITED', 'Announcement', id, { message: parsed.value.message }, undefined, ctx.userId);
    return { success: true, data: { id } };
  });

  /** Deletes a draft nobody has seen. */
  app.delete('/api/v1/admin/marketing/messages/:id', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const deleted = await prisma.announcement.deleteMany({ where: { id, status: 'DRAFT' } });
    if (!deleted.count) return reply.status(409).send({ success: false, error: 'Only a draft can be deleted. End a live message instead.' });
    await deps.logAudit('ADMIN_MESSAGE_DELETED', 'Announcement', id, {}, undefined, ctx.userId);
    return { success: true, data: { id } };
  });
}
