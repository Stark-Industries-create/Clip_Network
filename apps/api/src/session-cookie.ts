import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Browser sessions live in an httpOnly cookie, so a script injected into the page cannot read the
 * session token. API clients keep using `Authorization: Bearer` or `X-Api-Key`.
 */
export const SESSION_COOKIE = 'cn_session';

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Value of one cookie from the request's Cookie header (no @fastify/cookie dependency). */
export function readCookie(request: FastifyRequest, name: string): string | undefined {
  const header = request.headers.cookie;
  if (typeof header !== 'string' || !header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0 || part.slice(0, eq).trim() !== name) continue;
    const raw = part.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1');
    try {
      return decodeURIComponent(raw) || undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Secure in production unless the app is deliberately served over plain http; SESSION_COOKIE_SECURE
 * ('true' / 'false') overrides.
 */
function secureCookie(): boolean {
  const flag = process.env['SESSION_COOKIE_SECURE']?.trim().toLowerCase();
  if (flag === 'true') return true;
  if (flag === 'false') return false;
  return process.env['NODE_ENV'] === 'production' && !(process.env['PUBLIC_APP_URL'] ?? '').trim().startsWith('http://');
}

function cookieAttributes(maxAgeSec: number | null) {
  const parts = ['Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (maxAgeSec !== null) {
    parts.push(`Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`);
    parts.push(`Expires=${new Date(Date.now() + Math.max(0, maxAgeSec) * 1000).toUTCString()}`);
  }
  if (secureCookie()) parts.push('Secure');
  return parts.join('; ');
}

/**
 * Starts a browser session. `maxAgeMs` null makes a browser-session cookie (gone when the browser
 * closes; used when "keep me signed in" is off); the server-side session still expires on its own.
 */
export function setSessionCookie(reply: FastifyReply, token: string, maxAgeMs: number | null) {
  void reply.header('set-cookie', `${SESSION_COOKIE}=${token}; ${cookieAttributes(maxAgeMs === null ? null : maxAgeMs / 1000)}`);
}

/**
 * A short-lived httpOnly cookie that ties a sign-in attempt (for example Google's `state`) to the browser
 * that started it, so a callback replayed in another browser cannot sign that browser in (login CSRF).
 */
export function setFlowCookie(reply: FastifyReply, name: string, value: string, maxAgeSec: number) {
  void reply.header('set-cookie', `${name}=${value}; ${cookieAttributes(maxAgeSec)}`);
}

export function clearSessionCookie(reply: FastifyReply) {
  void reply.header('set-cookie', `${SESSION_COOKIE}=; ${cookieAttributes(0)}`);
}

/**
 * The raw session token is returned in the response body only to non-browser clients. Browsers always
 * send Origin on POST, so a page (and any script injected into it) never sees the token.
 */
export function exposeTokenInBody(request: FastifyRequest): boolean {
  return !request.headers.origin;
}

/** True when the request carries an explicit credential header (bearer token or API key). */
function hasHeaderCredential(request: FastifyRequest): boolean {
  const auth = request.headers.authorization;
  const apiKey = request.headers['x-api-key'];
  return (typeof auth === 'string' && auth.trim().length > 0) || (typeof apiKey === 'string' && apiKey.trim().length > 0);
}

/** Origin (or, failing that, Referer's origin) is one the app is served from. */
export function isAllowedRequestOrigin(request: FastifyRequest, allowedOrigins: { has(origin: string): boolean }): boolean {
  let origin = typeof request.headers.origin === 'string' && request.headers.origin !== 'null' ? request.headers.origin : '';
  if (!origin && typeof request.headers.referer === 'string') {
    try {
      origin = new URL(request.headers.referer).origin;
    } catch {
      origin = '';
    }
  }
  if (!origin) return false;
  const normalized = origin.trim().replace(/\/$/, '');
  if (allowedOrigins.has(normalized)) return true;
  // Same origin as the API itself (web and API behind one proxy).
  try {
    const host = request.headers.host;
    return typeof host === 'string' && new URL(normalized).host === host.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * CSRF guard: a state-changing request that would be authenticated by the session cookie must come
 * from an allowed origin. Bearer / API-key requests cannot be forged cross-site and are exempt, as are
 * requests without the cookie (webhooks, server-to-server).
 */
export function registerCookieCsrfGuard(app: FastifyInstance, allowedOrigins: { has(origin: string): boolean }) {
  app.addHook('onRequest', async (request, reply) => {
    if (!UNSAFE_METHODS.has(request.method)) return;
    if (!readCookie(request, SESSION_COOKIE) || hasHeaderCredential(request)) return;
    if (isAllowedRequestOrigin(request, allowedOrigins)) return;
    return reply.code(403).send({
      success: false,
      errorCode: 'CSRF_ORIGIN_REJECTED',
      error: 'This request did not come from the Clip Network app. Refresh the page and try again.',
    });
  });
}
