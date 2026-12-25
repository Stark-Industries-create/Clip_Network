import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import type { EmailClip } from '../integrations/email.js';
import { createPresignedS3Url, getS3StorageConfig } from '../integrations/storage.js';

/**
 * The links inside emails that must work without signing in: the still frame of a clip, and turning off
 * "Tips and weekly summary". An email is opened days later, on any device, so a one-hour storage link or the
 * session cookie will not do. Each link carries a signature made for one purpose and one id, so nobody can
 * guess another clip's or person's. A picture link stops working when the clip is deleted.
 */
type Purpose = 'clip' | 'tips';

function signature(purpose: Purpose, id: string): string | null {
  const key = process.env['ENCRYPTION_MASTER_KEY']?.trim();
  return key ? createHmac('sha256', key).update(`email-link:v1:${purpose}:${id}`).digest('base64url') : null;
}

function valid(purpose: Purpose, id: string, given: unknown): boolean {
  const expected = signature(purpose, id);
  if (!expected || typeof given !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

function signedLink(purpose: Purpose, id: string, path: string): string | null {
  const app = (process.env['PUBLIC_APP_URL'] ?? '').trim().replace(/\/$/, '');
  const s = signature(purpose, id);
  return app && s ? `${app}${path}/${encodeURIComponent(id)}?s=${s}` : null;
}

/** Where someone turns off "Tips and weekly summary" without signing in; null when links cannot be signed. */
export const unsubscribeUrl = (userId: string) => signedLink('tips', userId, '/api/v1/email/unsubscribe');

const MAX_PICTURES = 3;
const PICTURE_SELECT = { id: true, title: true, durationSec: true, thumbnailKey: true } as const;

/** Up to three clips as an email shows them: still frame, title and length, each opening its own page. */
export async function emailClips(
  prisma: PrismaClient, workspaceId: string, which: { clipIds: string[] } | { sourceVideoId: string } | { waiting: true } | { latest: true },
): Promise<EmailClip[]> {
  const app = (process.env['PUBLIC_APP_URL'] ?? '').trim().replace(/\/$/, '');
  const rows = await prisma.clipJob.findMany({
    where: {
      workspaceId, executionStatus: 'COMPLETED', thumbnailKey: { not: null },
      ...('clipIds' in which ? { id: { in: which.clipIds } }
        : 'sourceVideoId' in which ? { sourceVideoId: which.sourceVideoId }
          : 'latest' in which ? { approvalStatus: { not: 'REJECTED' } }
            : { approvalStatus: { in: ['AWAITING_APPROVAL', 'NEEDS_REVIEW'] } }),
    },
    orderBy: 'waiting' in which || 'latest' in which ? { completedAt: 'desc' } : { createdAt: 'asc' }, take: MAX_PICTURES, select: PICTURE_SELECT,
  });
  return rows.flatMap((clip) => {
    const imageUrl = signedLink('clip', clip.id, '/api/v1/email/clip');
    return imageUrl ? [{ title: clip.title, durationSec: clip.durationSec, imageUrl, url: `${app}/clips/${clip.id}` }] : [];
  });
}

/** One plain page in the look of the emails. Every word is ours: nothing from the request is shown. */
function page(reply: FastifyReply, status: number, title: string, text: string, button?: string) {
  return reply.status(status).header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex')
    .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'")
    .type('text/html; charset=utf-8').send(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>
:root{color-scheme:light dark;--bg:#F3F2EE;--card:#fff;--line:#E2E0D9;--text:#0B0B0D;--body:#4A4A50}
@media (prefers-color-scheme:dark){:root{--bg:#0B0B0D;--card:#141417;--line:#26262B;--text:#F4F4F5;--body:#B4B4BB}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);font:16px/1.6 -apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:var(--body)}
main{box-sizing:border-box;width:min(440px,calc(100% - 32px));padding:32px;background:var(--card);border:1px solid var(--line);border-radius:6px}
h1{margin:0 0 12px;font-size:24px;line-height:1.2;letter-spacing:-.02em;color:var(--text)}p{margin:0}
button{margin-top:24px;min-height:48px;padding:0 24px;border:0;border-radius:6px;background:#C0FF10;color:#0B0B0D;font:700 16px/1 inherit;font-family:inherit;cursor:pointer}
</style></head><body><main><h1>${title}</h1><p>${text}</p>${button ? `<form method="post"><button type="submit">${button}</button></form>` : ''}</main></body></html>`);
}

export function registerEmailLinkRoutes(root: FastifyInstance, prisma: PrismaClient) {
  void root.register(async (app) => {
    // Mail apps and the page's own button post a form ("List-Unsubscribe=One-Click"); the link says it all.
    app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 1024 }, (_request, _body, done) => done(null, {}));

    app.get<{ Params: { id: string }; Querystring: { s?: string } }>('/api/v1/email/clip/:id', async (request, reply) => {
      const missing = () => reply.status(404).send({ success: false, error: 'Picture not found.' });
      const { id } = request.params;
      if (!valid('clip', id, request.query.s)) return missing();
      const clip = await prisma.clipJob.findUnique({ where: { id }, select: { thumbnailKey: true } });
      const storage = getS3StorageConfig();
      if (!clip?.thumbnailKey || !storage) return missing();
      // Sent from here instead of redirecting: mail services keep a copy of the picture under this address.
      const file = await fetch(createPresignedS3Url({ config: storage, method: 'GET', objectKey: clip.thumbnailKey, expiresSec: 60 }), { signal: AbortSignal.timeout(10_000) })
        .catch(() => null);
      const type = file?.headers.get('content-type') ?? '';
      if (!file?.ok) return missing();
      return reply.header('Cache-Control', 'public, max-age=86400').header('Cross-Origin-Resource-Policy', 'cross-origin')
        .type(/^image\/(jpeg|png|webp)$/.test(type) ? type : 'image/jpeg').send(Buffer.from(await file.arrayBuffer()));
    });

    const badLink = (reply: FastifyReply) => page(reply, 400, 'This link does not work',
      'Open the link from the email again, or sign in and change it in Settings, Notifications.');

    // Opening the link changes nothing: mail scanners open every link. Only the button, or the mail app's own
    // Unsubscribe, posts.
    app.get<{ Params: { id: string }; Querystring: { s?: string } }>('/api/v1/email/unsubscribe/:id', async (request, reply) => (
      valid('tips', request.params.id, request.query.s)
        ? page(reply, 200, 'Stop tips and weekly summary?', 'You will still hear about your clips, posts, plan and security.', 'Stop these emails')
        : badLink(reply)));

    app.post<{ Params: { id: string }; Querystring: { s?: string } }>('/api/v1/email/unsubscribe/:id', async (request, reply) => {
      const { id } = request.params;
      if (!valid('tips', id, request.query.s)) return badLink(reply);
      const user = await prisma.user.findUnique({ where: { id }, select: { notificationPrefsJson: true } });
      if (user) {
        let prefs: Record<string, unknown> = {};
        try { prefs = JSON.parse(user.notificationPrefsJson || '{}') as Record<string, unknown>; } catch { /* keep the defaults */ }
        await prisma.user.update({ where: { id }, data: { notificationPrefsJson: JSON.stringify({ ...prefs, tips: false }) } });
      }
      return page(reply, 200, 'Tips and weekly summary are off', 'You can turn them on again in Settings, Notifications.');
    });
  });
}
