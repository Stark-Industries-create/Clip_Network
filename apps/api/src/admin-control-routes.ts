import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { requireSuperAdmin } from './auth.js';
import { ensureCurrentBillingPeriod } from './billing-period.js';
import { resumePlanHolds } from './engines/distribution/pipeline.js';
import type { LogAudit } from './engines/shared.js';
import { getS3StorageConfig } from './integrations/storage.js';
import { newConfirmationLink, newPasswordResetLink } from './services/account-links.js';
import { deleteClip, removeDeletedMedia } from './services/clip-deletion.js';
import { clipMakingPauseState, setClipMakingPause } from './services/clip-making-pause.js';
import { s3RetentionStorage } from './services/media-retention.js';
import { queueMetrics } from './services/queue-metrics.js';
import { shareUrl } from './share-routes.js';

/**
 * What staff can change by hand, next to the read models in admin-console-routes.ts: pause clip making, give a
 * workspace extra clips, take a clip down, and help a person into their account. Company admins only, and every
 * change is written to the audit log.
 */

const MAX_EXTRA_CLIPS = 500;

/** The ids and share codes a person may paste: a bare one, or any part of a link's path or query. */
export function clipCandidates(raw: string) {
  const text = raw.trim().slice(0, 500);
  const parts = [text];
  try {
    const url = new URL(text);
    parts.push(...url.pathname.split('/'), ...url.searchParams.values());
  } catch { /* not a link */ }
  return [...new Set(parts.filter((part) => /^[A-Za-z0-9_-]{6,64}$/.test(part)))].slice(0, 20);
}

export function registerAdminControlRoutes(app: FastifyInstance, prisma: PrismaClient, deps: { logAudit: LogAudit }) {
  const reasonOf = (body: unknown) => {
    const reason = (body as { reason?: unknown } | null)?.reason;
    return typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 200) : null;
  };

  // -----------------------------------------------------------------------------------------------------------
  // Clip making: one switch that keeps workers from starting anything new.
  async function pauseReport() {
    const [state, queue] = await Promise.all([clipMakingPauseState(prisma), queueMetrics(prisma)]);
    return {
      ...state,
      waiting: queue.waiting.analysis.count + queue.waiting.render.count + queue.waiting.versions.count,
      running: queue.running.analysis + queue.running.render + queue.running.versions,
    };
  }

  app.get('/api/v1/admin/clip-making-pause', async (request, reply) => {
    if (!await requireSuperAdmin(prisma, request, reply)) return;
    return { success: true, data: await pauseReport() };
  });

  app.put('/api/v1/admin/clip-making-pause', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const paused = (request.body as { paused?: unknown } | null)?.paused;
    if (typeof paused !== 'boolean') return reply.status(400).send({ success: false, error: 'Choose pause or resume.' });
    const reason = reasonOf(request.body);
    const before = await clipMakingPauseState(prisma);
    await setClipMakingPause(prisma, paused, reason, ctx.userId);
    if (before.paused !== paused) {
      await deps.logAudit(paused ? 'ADMIN_CLIP_MAKING_PAUSED' : 'ADMIN_CLIP_MAKING_RESUMED', 'ClipMakingPause', 'clip-making', { reason }, undefined, ctx.userId);
    }
    return { success: true, data: await pauseReport() };
  });

  // -----------------------------------------------------------------------------------------------------------
  // Extra clips for this month only, like the ones an invite earns.
  app.post('/api/v1/admin/workspaces/:workspaceId/extra-clips', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const { workspaceId } = request.params as { workspaceId: string };
    const clips = (request.body as { clips?: unknown } | null)?.clips;
    if (typeof clips !== 'number' || !Number.isInteger(clips) || clips < 1 || clips > MAX_EXTRA_CLIPS) {
      return reply.status(400).send({ success: false, error: `Choose a whole number from 1 to ${MAX_EXTRA_CLIPS}.` });
    }
    // A new month takes last month's extra clips away, so that has to happen before these are added.
    if (!await ensureCurrentBillingPeriod(prisma, workspaceId)) return reply.status(404).send({ success: false, error: 'This workspace no longer exists.' });
    const updated = await prisma.workspace.update({
      where: { id: workspaceId }, data: { monthlyClipLimit: { increment: clips }, bonusClips: { increment: clips } },
      select: { monthlyClipLimit: true, bonusClips: true },
    });
    const resumed = await resumePlanHolds(prisma, workspaceId);
    await deps.logAudit('ADMIN_EXTRA_CLIPS_GIVEN', 'Workspace', workspaceId, { clips, reason: reasonOf(request.body) }, workspaceId, ctx.userId);
    return { success: true, data: { clipLimit: updated.monthlyClipLimit, bonusClips: updated.bonusClips, resumedRecordings: resumed } };
  });

  // -----------------------------------------------------------------------------------------------------------
  // Take one clip down, for example after a copyright complaint. Found by its id, its share link, its page in the app
  // or the link of a post made from it.
  app.get('/api/v1/admin/clips/lookup', async (request, reply) => {
    if (!await requireSuperAdmin(prisma, request, reply)) return;
    const raw = (request.query as { q?: unknown }).q;
    const candidates = clipCandidates(typeof raw === 'string' ? raw : '');
    const clips = candidates.length ? await prisma.clipJob.findMany({
      where: { OR: [
        { id: { in: candidates } }, { shareToken: { in: candidates } }, { publishPosts: { some: { externalPostId: { in: candidates } } } },
      ] },
      select: {
        id: true, title: true, workspaceId: true, executionStatus: true, createdAt: true, shareToken: true,
        workspace: { select: { name: true } },
        publishPosts: { select: { platform: true, status: true, externalPostId: true } },
      },
      take: 5,
    }) : [];
    return {
      success: true,
      data: { clips: clips.map((clip) => ({
        id: clip.id, title: clip.title, workspaceId: clip.workspaceId, workspaceName: clip.workspace.name, executionStatus: clip.executionStatus,
        createdAt: clip.createdAt, shareUrl: clip.shareToken ? shareUrl(clip.shareToken) : null,
        livePosts: clip.publishPosts.filter((post) => post.status === 'PUBLISHED_LIVE').map((post) => post.platform),
      })) },
    };
  });

  app.post('/api/v1/admin/clips/:clipId/remove', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const clip = await prisma.clipJob.findUnique({ where: { id: clipId }, select: { workspaceId: true } });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    const result = await deleteClip(prisma, clip.workspaceId, clipId);
    if (!result.ok) return reply.status(409).send({ success: false, error: result.error });
    await deps.logAudit('ADMIN_CLIP_REMOVED', 'ClipJob', clipId, { title: result.title, reason: reasonOf(request.body) }, clip.workspaceId, ctx.userId);
    // The files go right after, without keeping the person waiting; the hourly upkeep retries what fails.
    const storage = getS3StorageConfig();
    if (storage) {
      void removeDeletedMedia(prisma, s3RetentionStorage(storage)).catch((error: unknown) => {
        app.log.warn({ error: error instanceof Error ? error.message : 'UnknownError' }, 'Deleted files will be removed later');
      });
    }
    return { success: true, data: { removed: true } };
  });

  // -----------------------------------------------------------------------------------------------------------
  // Help a person into their account.
  const account = { id: true, email: true, name: true, emailVerifiedAt: true, status: true } as const;

  app.post('/api/v1/admin/users/:userId/confirm-email', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const { userId } = request.params as { userId: string };
    const user = await prisma.user.findUnique({ where: { id: userId }, select: account });
    if (!user) return reply.status(404).send({ success: false, error: 'This person no longer has an account.' });
    if (user.emailVerifiedAt) return reply.status(409).send({ success: false, error: 'This email address is already confirmed.' });
    await prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date(), emailVerificationToken: null } });
    await deps.logAudit('ADMIN_EMAIL_CONFIRMED', 'User', userId, {}, undefined, ctx.userId);
    return { success: true, data: { emailVerified: true } };
  });

  // `link` is "confirmation" or "password-reset". Answers only once the email provider took the message.
  app.post('/api/v1/admin/users/:userId/send-link/:link', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const { userId, link } = request.params as { userId: string; link: string };
    if (link !== 'confirmation' && link !== 'password-reset') return reply.status(404).send({ success: false, error: 'That link does not exist.' });
    const user = await prisma.user.findUnique({ where: { id: userId }, select: account });
    if (!user) return reply.status(404).send({ success: false, error: 'This person no longer has an account.' });
    if (user.status !== 'ACTIVE') return reply.status(409).send({ success: false, error: 'This person is suspended. Reactivate them first.' });
    if (link === 'confirmation' && user.emailVerifiedAt) return reply.status(409).send({ success: false, error: 'This email address is already confirmed.' });
    const { sent } = link === 'confirmation' ? await newConfirmationLink(prisma, user) : await newPasswordResetLink(prisma, user);
    const { delivered } = await sent;
    if (!delivered) return reply.status(502).send({ success: false, error: 'The email could not be sent. Check Email in Connected services, then try again.' });
    await deps.logAudit(link === 'confirmation' ? 'ADMIN_CONFIRMATION_LINK_SENT' : 'ADMIN_PASSWORD_RESET_SENT', 'User', userId, {}, undefined, ctx.userId);
    return { success: true, data: { sent: true } };
  });
}
