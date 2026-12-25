import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { requireAuth } from './auth.js';
import { roleCan } from './permissions.js';
import { createPresignedS3Url, getS3StorageConfig } from './integrations/storage.js';
import { clipFile } from './services/hd-clips.js';
import { SharedRateLimiter } from './services/rate-limit.js';
import type { LogAudit } from './engines/shared.js';
import { ensureReferralCode } from './services/referrals.js';

/** How long the video link on a share page works. The page asks for a new one each time it opens. */
export const SHARE_MEDIA_EXPIRES_SEC = 900;

// 18 random bytes give a 24-character base64url token: unguessable, and safe in a URL path as is.
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{16,64}$/;

function newShareToken(): string {
  return randomBytes(18).toString('base64url');
}

/** The share page's address: on the app host (PUBLIC_APP_URL), or a bare path when that is not set. */
export function shareUrl(token: string): string {
  const base = (process.env['PUBLIC_APP_URL']?.trim() || '').replace(/\/$/, '');
  return `${base}/c/${token}`;
}

const NOT_SHARED = 'This clip is no longer shared.';

/**
 * Opt-in public share links for one finished clip (/c/<token> in the web app). Turning sharing off clears the
 * token, so every link handed out before stops working; turning it on again makes a new one.
 */
export function registerShareRoutes(app: FastifyInstance, prisma: PrismaClient, deps: { logAudit: LogAudit }) {
  // Per address, shared by every API process. Generous enough for someone replaying a clip, low enough that
  // nobody walks the token space.
  const shareViewLimiter = new SharedRateLimiter(prisma, 'share-view', 120, 60_000);

  app.post('/api/v1/clips/:id/share', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    // Anyone who can review or edit clips may share one; a read-only viewer may not.
    if (!roleCan(ctx.workspaceRole, 'clip.review') && !roleCan(ctx.workspaceRole, 'clip.edit')) {
      return reply.status(403).send({
        success: false, errorCode: 'FORBIDDEN',
        error: "Your role in this workspace can't do this. Ask a workspace admin to change your role.",
      });
    }
    const enabled = (request.body as { enabled?: unknown } | null | undefined)?.enabled;
    if (typeof enabled !== 'boolean') {
      return reply.status(400).send({ success: false, errorCode: 'VALIDATION_ERROR', error: 'Send enabled as true or false.' });
    }
    const { id } = request.params as { id: string };
    const clip = await prisma.clipJob.findFirst({
      where: { id, workspaceId: ctx.workspaceId },
      select: { id: true, executionStatus: true, shareToken: true },
    });
    if (!clip) return reply.status(404).send({ success: false, errorCode: 'NOT_FOUND', error: 'That clip no longer exists.' });

    if (!enabled) {
      if (clip.shareToken) {
        await prisma.clipJob.update({ where: { id: clip.id }, data: { shareToken: null } });
        await deps.logAudit('CLIP_SHARE_DISABLED', 'ClipJob', clip.id, {}, ctx.workspaceId, ctx.userId);
      }
      return { success: true, data: { shareToken: null, url: null } };
    }

    if (clip.executionStatus !== 'COMPLETED') {
      return reply.status(409).send({
        success: false, errorCode: 'CLIP_NOT_READY', error: 'Only a finished clip can be shared. Wait until it is made.',
      });
    }
    if (clip.shareToken) return { success: true, data: { shareToken: clip.shareToken, url: shareUrl(clip.shareToken) } };

    const shareToken = newShareToken();
    // The share page links home with the workspace's invite code, so people who sign up from a shared clip
    // are credited to the workspace that shared it. Made here, never on the public read.
    await ensureReferralCode(prisma, ctx.workspaceId).catch(() => undefined);
    await prisma.clipJob.update({ where: { id: clip.id }, data: { shareToken } });
    await deps.logAudit('CLIP_SHARE_ENABLED', 'ClipJob', clip.id, {}, ctx.workspaceId, ctx.userId);
    return { success: true, data: { shareToken, url: shareUrl(shareToken) } };
  });

  // Public: no sign-in. Answers only what the share page shows, never ids, emails or storage keys.
  app.get('/api/v1/share/:token', async (request, reply) => {
    const rate = await shareViewLimiter.check(request.ip);
    if (!rate.allowed) {
      return reply.status(429).send({ success: false, errorCode: 'RATE_LIMITED', error: `Too many requests. Retry in ${rate.retryAfterSec}s.` });
    }
    reply.header('Cache-Control', 'no-store');
    const { token } = request.params as { token: string };
    const clip = TOKEN_SHAPE.test(token)
      ? await prisma.clipJob.findUnique({
        where: { shareToken: token },
        select: {
          id: true, workspaceId: true, hdAt: true, title: true, durationSec: true, executionStatus: true, outputMp4Path: true,
          creator: { select: { displayName: true } },
          workspace: { select: { name: true, referralCode: true } },
        },
      })
      : null;
    if (!clip || clip.executionStatus !== 'COMPLETED') {
      return reply.status(404).send({ success: false, errorCode: 'NOT_FOUND', error: NOT_SHARED });
    }
    // The same short-lived signed GET the signed-in clip page plays (GET /api/v1/clips/:clipId/media-url).
    // Null when the install keeps media locally or the video was removed by media retention.
    const s3 = getS3StorageConfig(true);
    const mediaUrl = s3 && clip.outputMp4Path
      ? createPresignedS3Url({ config: s3, method: 'GET', objectKey: (await clipFile(prisma, clip, clip.outputMp4Path)).key, expiresSec: SHARE_MEDIA_EXPIRES_SEC })
      : null;
    return {
      success: true,
      data: {
        title: clip.title,
        durationSec: clip.durationSec,
        creatorName: clip.creator.displayName,
        workspaceName: clip.workspace.name,
        // The public invite code (the same one the workspace hands out as clipnetwork.io/?ref=CODE), or null.
        inviteCode: clip.workspace.referralCode ?? null,
        mediaUrl,
        ...(mediaUrl ? { expiresSec: SHARE_MEDIA_EXPIRES_SEC } : {}),
      },
    };
  });
}
