import {
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { promisify } from 'node:util';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { markSeen } from './services/presence.js';
import type { PrismaClient } from '@prisma/client';
import type { SystemRole, WorkspaceRole } from '@clip-network/shared';
import { roleCan, type Permission } from './permissions.js';
import { readCookie, SESSION_COOKIE } from './session-cookie.js';

// Operators and editors see everything a viewer sees and nothing that needs MEMBER; what they may do
// beyond that is listed per permission in permissions.ts.
// A CLIENT ranks below VIEWER, so every workspace route (VIEWER and up) refuses it; it reaches only its own
// account routes (minRole 'CLIENT') and the campaign-scoped review routes in engines/editing/client-routes.ts.
const ROLE_WEIGHT: Record<WorkspaceRole, number> = {
  CLIENT: 0.5,
  VIEWER: 1,
  EDITOR: 1.4,
  OPERATOR: 1.6,
  MEMBER: 2,
  ADMIN: 3,
  OWNER: 4,
};

export interface AuthContext {
  userId: string;
  email: string;
  name: string;
  systemRole: SystemRole;
  userStatus: string;
  emailVerified: boolean;
  onboardingCompleted: boolean;
  workspaceId: string;
  workspaceRole: WorkspaceRole;
  authMethod: 'SESSION' | 'API_KEY';
  sessionId?: string;
  /** Two-step sign-in (TOTP) is turned on for this user. */
  twoFactorEnabled?: boolean;
}

/**
 * Super admins must have two-step sign-in turned on. REQUIRE_ADMIN_2FA=false turns the rule off,
 * 'true' turns it on anywhere; otherwise it applies everywhere except development and tests.
 */
export function adminTwoFactorRequired(): boolean {
  const flag = process.env['REQUIRE_ADMIN_2FA']?.trim().toLowerCase();
  if (flag === 'false') return false;
  if (flag === 'true') return true;
  // On everywhere except local development and tests, so a server with NODE_ENV unset is still covered.
  const nodeEnv = process.env['NODE_ENV']?.trim().toLowerCase();
  return nodeEnv !== 'development' && nodeEnv !== 'test';
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function generateOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

const scryptAsync = promisify(scrypt) as (password: string, salt: string, keylen: number) => Promise<Buffer>;
/** A real hash of a random password: unknown accounts pay the same scrypt cost as known ones. */
const DUMMY_PASSWORD_HASH = hashPassword(randomBytes(16).toString('hex'));

/**
 * Non-blocking password check for login. Always runs scrypt once, also when the account does not
 * exist, so response time does not reveal which emails are registered.
 */
export async function verifyPasswordAsync(password: string, storedHash: string | null | undefined): Promise<boolean> {
  const parts = (storedHash ?? '').split(':');
  const valid = parts.length === 3 && parts[0] === 'scrypt' && Boolean(parts[1]) && Boolean(parts[2]);
  const [, salt, expectedHex] = valid ? parts : DUMMY_PASSWORD_HASH.split(':');
  const actual = await scryptAsync(password, salt!, 64);
  const expected = Buffer.from(expectedHex!, 'hex');
  return valid && actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function hasBillingWebhookSecret() {
  return Boolean(process.env['BILLING_WEBHOOK_SECRET']?.trim()) || process.env['NODE_ENV'] === 'test';
}

/** Secret for the legacy signed billing webhook. Unset means the webhook is disabled (fail closed). */
export function getBillingWebhookSecret(): string {
  const secret = process.env['BILLING_WEBHOOK_SECRET']?.trim();
  if (secret) return secret;
  if (process.env['NODE_ENV'] === 'test') return 'test-clip-network-billing-webhook-secret';
  throw new Error('BILLING_WEBHOOK_SECRET is not set');
}

export function computeWebhookSignature(rawPayload: string, secret = getBillingWebhookSecret()): string {
  return createHmac('sha256', secret).update(rawPayload, 'utf8').digest('hex');
}

export function verifyWebhookSignature(
  rawPayload: string,
  signatureHeader: string | undefined,
  secret = getBillingWebhookSecret(),
): boolean {
  if (!signatureHeader) return false;
  const normalized = signatureHeader.startsWith('sha256=')
    ? signatureHeader.slice('sha256='.length)
    : signatureHeader;
  const expected = computeWebhookSignature(rawPayload, secret);
  const a = Buffer.from(normalized, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number,
  ) {}

  private checksSinceSweep = 0;

  check(key: string): { allowed: boolean; remaining: number; retryAfterSec: number } {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    // Drop idle keys now and then so one-off keys (per IP, per email) do not pile up forever.
    if (++this.checksSinceSweep >= 1000) {
      this.checksSinceSweep = 0;
      for (const [k, stamps] of this.buckets) {
        if ((stamps[stamps.length - 1] ?? 0) <= cutoff) this.buckets.delete(k);
      }
    }
    const recent = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= this.maxRequests) {
      const oldest = recent[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.buckets.set(key, recent);
      return { allowed: false, remaining: 0, retryAfterSec };
    }
    recent.push(now);
    this.buckets.set(key, recent);
    return { allowed: true, remaining: this.maxRequests - recent.length, retryAfterSec: 0 };
  }
}

/** Session lookups are cached this long (`AUTH_CACHE_MS`, 0-60000, default 3000; 0 turns the cache off). */
export function authCacheMs(env: NodeJS.ProcessEnv = process.env) {
  const value = Number(env['AUTH_CACHE_MS'] ?? 3000);
  return Number.isInteger(value) && value >= 0 && value <= 60_000 ? value : 3000;
}

function loadSession(prisma: PrismaClient, tokenHash: string) {
  return prisma.session.findUnique({
    where: { tokenHash },
    include: { user: { include: { memberships: { orderBy: { createdAt: 'asc' } } } } },
  });
}
type LoadedSession = Awaited<ReturnType<typeof loadSession>>;

/**
 * Every signed-in request checked its session with three queries (session, user, memberships), and a page load
 * sends several requests with the same session at once. Lookups are shared for AUTH_CACHE_MS: requests in flight
 * together make one lookup, and later ones reuse it. Any write through Prisma to a session, user or membership
 * clears the cache in this process at once (sign-out, password reset, suspension, role change, 2FA); another API
 * replica sees such a change within AUTH_CACHE_MS at most. A generation number keeps a lookup that started before
 * a write from being stored after it.
 *
 * A write that names one user (authWriteUser) clears only that user's lookups and the ones still in flight, so one
 * person signing in or changing a setting does not make every other signed-in request look its session up again.
 * A new session or user clears nothing: no cached lookup can refer to it.
 */
const sessionCache = new Map<string, { expires: number; generation: number; value: Promise<LoadedSession>; userId?: string | null }>();
let cacheGeneration = 0;
const AUTH_MODELS = new Set(['Session', 'User', 'WorkspaceMember']);
const READ_ACTIONS = new Set(['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy']);

export function clearAuthCache() {
  cacheGeneration++;
  sessionCache.clear();
}

/** Drops one user's cached lookups and every lookup not finished yet (its user is not known). */
function clearAuthCacheForUser(userId: string) {
  for (const [tokenHash, entry] of sessionCache) {
    if (entry.userId === undefined || entry.userId === userId) sessionCache.delete(tokenHash);
  }
}

const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/**
 * Who a write to an auth table affects: 'none' for a new session, a user id when the write names exactly one user,
 * 'all' otherwise (and for anything not recognised). Pure.
 */
export function authWriteUser(model: string, operation: string, args: unknown): 'none' | 'all' | { userId: string } {
  const { where, data } = (args ?? {}) as { where?: Record<string, unknown>; data?: Record<string, unknown> };
  // A new session or a new user: nothing cached can refer to it yet.
  const creates = operation === 'create' || operation === 'createMany' || operation === 'createManyAndReturn';
  if ((model === 'Session' || model === 'User') && creates) return 'none';
  if (model === 'User' && isId(where?.['id'])) return { userId: where['id'] };
  if (model === 'Session' || model === 'WorkspaceMember') {
    const compound = where?.['workspaceId_userId'] as { userId?: unknown } | undefined;
    const userId = where?.['userId'] ?? compound?.userId ?? (operation === 'create' ? data?.['userId'] : undefined);
    if (isId(userId)) return { userId };
  }
  return 'all';
}

/**
 * `prisma` with the session cache cleared on every write to the tables a session check reads. Every client the app
 * makes goes through this (db.ts). Query extensions also cover writes inside transactions.
 */
export function withAuthCacheInvalidation(prisma: PrismaClient): PrismaClient {
  return prisma.$extends({
    query: {
      async $allOperations({ model, operation, args, query }) {
        // Deleting a workspace removes its memberships by cascade, which Prisma does not report as membership writes.
        const write = !!model && ((AUTH_MODELS.has(model) && !READ_ACTIONS.has(operation))
          || (model === 'Workspace' && operation.startsWith('delete')));
        if (!write) return query(args);
        const scope = model === 'Workspace' ? 'all' : authWriteUser(model, operation, args);
        const clear = () => { if (scope === 'all') clearAuthCache(); else if (scope !== 'none') clearAuthCacheForUser(scope.userId); };
        clear();
        const result = await query(args);
        clear();
        return result;
      },
    },
  }) as unknown as PrismaClient;
}

function cachedSession(prisma: PrismaClient, tokenHash: string): Promise<LoadedSession> {
  const ttl = authCacheMs();
  if (!ttl) return loadSession(prisma, tokenHash);
  const now = Date.now();
  const hit = sessionCache.get(tokenHash);
  if (hit && hit.expires > now && hit.generation === cacheGeneration) return hit.value;
  if (sessionCache.size > 50_000) sessionCache.clear();
  const generation = cacheGeneration;
  const value = loadSession(prisma, tokenHash);
  const entry: { expires: number; generation: number; value: Promise<LoadedSession>; userId?: string | null } = { expires: now + ttl, generation, value };
  sessionCache.set(tokenHash, entry);
  value.then((session) => { entry.userId = session?.userId ?? null; }, () => undefined);
  // A failed lookup is not kept.
  value.catch(() => { if (sessionCache.get(tokenHash)?.value === value) sessionCache.delete(tokenHash); });
  return value;
}

export async function resolveAuthContext(
  prisma: PrismaClient,
  request: FastifyRequest,
): Promise<AuthContext | null> {
  const apiKeyHeader = request.headers['x-api-key'];
  const authHeader = request.headers['authorization'];
  const requestedWorkspaceId =
    typeof request.headers['x-workspace-id'] === 'string'
      ? request.headers['x-workspace-id'].trim()
      : undefined;

  // 1. API Key Authentication (X-Api-Key)
  if (typeof apiKeyHeader === 'string' && apiKeyHeader.trim().length > 0) {
    const keyHash = sha256Hex(apiKeyHeader.trim());
    const keyRecord = await prisma.apiKey.findUnique({
      where: { keyHash },
      include: {
        user: true,
        workspace: true,
      },
    });
    if (!keyRecord || keyRecord.revokedAt || keyRecord.user.status !== 'ACTIVE') {
      return null;
    }
    const membership = await prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: {
          workspaceId: keyRecord.workspaceId,
          userId: keyRecord.userId,
        },
      },
    });
    if (!membership) return null;

    // Once a minute at most: a write on every API call made each integration request a database write.
    if (!keyRecord.lastUsedAt || Date.now() - keyRecord.lastUsedAt.getTime() > 60_000) {
      await prisma.apiKey.update({
        where: { id: keyRecord.id },
        data: { lastUsedAt: new Date() },
      });
    }

    return {
      userId: keyRecord.user.id,
      email: keyRecord.user.email,
      name: keyRecord.user.name,
      systemRole: keyRecord.user.systemRole as SystemRole,
      userStatus: keyRecord.user.status,
      emailVerified: Boolean(keyRecord.user.emailVerifiedAt),
      onboardingCompleted: keyRecord.user.onboardingCompleted,
      workspaceId: keyRecord.workspaceId,
      // Keys act at most as MEMBER: billing, members, keys and other admin actions need a signed-in person.
      workspaceRole: ROLE_WEIGHT[membership.role as WorkspaceRole] > ROLE_WEIGHT.MEMBER ? 'MEMBER' : membership.role as WorkspaceRole,
      authMethod: 'API_KEY',
    };
  }

  // 2. Session token: Authorization: Bearer (API clients, tests) or the httpOnly session cookie
  // (browsers). An Authorization header always wins, so a cookie never mixes with an explicit credential.
  const bearerToken = typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
    ? authHeader.slice('Bearer '.length).trim()
    : undefined;
  const cookieToken = typeof authHeader === 'string' ? undefined : readCookie(request, SESSION_COOKIE);
  if (bearerToken !== undefined || cookieToken) {
    const rawToken = bearerToken ?? cookieToken ?? '';
    if (!rawToken) return null;
    const tokenHash = sha256Hex(rawToken);
    const session = await cachedSession(prisma, tokenHash);

    if (!session || session.expiresAt.getTime() < Date.now()) {
      return null;
    }
    if (session.user.status !== 'ACTIVE') {
      return null;
    }

    const membership = requestedWorkspaceId
      ? session.user.memberships.find((m) => m.workspaceId === requestedWorkspaceId)
      : session.user.memberships[0];

    if (!membership) return null;
    markSeen(prisma, session.user.id);

    return {
      userId: session.user.id,
      email: session.user.email,
      name: session.user.name,
      systemRole: session.user.systemRole as SystemRole,
      userStatus: session.user.status,
      emailVerified: Boolean(session.user.emailVerifiedAt),
      onboardingCompleted: session.user.onboardingCompleted,
      workspaceId: membership.workspaceId,
      workspaceRole: membership.role as WorkspaceRole,
      authMethod: 'SESSION',
      sessionId: session.id,
      twoFactorEnabled: Boolean(session.user.totpEnabledAt),
    };
  }

  return null;
}

export async function requireAuth(
  prisma: PrismaClient,
  request: FastifyRequest,
  reply: FastifyReply,
  minRole: WorkspaceRole = 'VIEWER',
): Promise<AuthContext | null> {
  const ctx = await resolveAuthContext(prisma, request);
  if (!ctx) {
    void reply.status(401).send({
      success: false,
      errorCode: 'UNAUTHORIZED',
      error: 'Your session expired. Sign in again.',
    });
    return null;
  }
  if (ROLE_WEIGHT[ctx.workspaceRole] < ROLE_WEIGHT[minRole]) {
    if (ctx.authMethod === 'API_KEY' && ROLE_WEIGHT[minRole] > ROLE_WEIGHT.MEMBER) {
      // Say why, so an integration that used an admin's key knows what changed.
      void reply.status(403).send({
        success: false,
        errorCode: 'API_KEY_ROLE_LIMIT',
        error: 'API keys can only do what a Member can. Sign in as an Owner or Admin to do this.',
      });
      return null;
    }
    void reply.status(403).send({
      success: false,
      errorCode: 'FORBIDDEN',
      error: ROLE_WEIGHT[minRole] > ROLE_WEIGHT.MEMBER
        ? 'Only a workspace admin can do this. Ask your workspace owner.'
        : ROLE_DENIED_MESSAGE,
    });
    return null;
  }
  return ctx;
}

export async function requireSuperAdmin(
  prisma: PrismaClient,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<AuthContext | null> {
  const ctx = await resolveAuthContext(prisma, request);
  if (!ctx) {
    void reply.status(401).send({
      success: false,
      errorCode: 'UNAUTHORIZED',
      error: 'Authentication required.',
    });
    return null;
  }
  if (ctx.systemRole !== 'SUPER_ADMIN' || !ctx.emailVerified || ctx.authMethod !== 'SESSION') {
    void reply.status(403).send({
      success: false,
      errorCode: 'FORBIDDEN_ADMIN_ONLY',
      error: 'Platform SUPER_ADMIN role is required.',
    });
    return null;
  }
  if (adminTwoFactorRequired() && !ctx.twoFactorEnabled) {
    void reply.status(403).send({
      success: false,
      errorCode: 'ADMIN_2FA_REQUIRED',
      error: 'Turn on two-step sign-in in Settings > Profile before using admin tools.',
    });
    return null;
  }
  return ctx;
}

const BLOCKED_SSRF_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  '[::1]',
  '169.254.169.254',
  'metadata.google.internal',
]);

/**
 * SSRF Guard: Ensures user-supplied creator channel or stream URLs use public HTTP(S) origins only.
 */
export function assertSafeExternalUrl(rawUrl: string): { safe: boolean; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { safe: false, reason: 'Enter a valid link.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { safe: false, reason: 'Use a link that starts with https://.' };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    BLOCKED_SSRF_HOSTS.has(host) ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost') ||
    (isIP(host) && isPrivateAddress(host)) ||
    // Hosts that are numbers (decimal, hex or short dotted forms) resolve to IPs without a dotted quad.
    (!isIP(host) && /^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+)){0,3}$/.test(host))
  ) {
    return { safe: false, reason: 'That link can\'t be used. Paste the public channel link.' };
  }
  return { safe: true };
}

function ipv4Number(address: string) {
  return address.split('.').reduce((value, part) => value * 256 + Number(part), 0);
}

const PRIVATE_V4: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];

/** True for loopback, private, link-local, CGNAT, documentation, multicast and reserved addresses (v4 and v6). */
export function isPrivateAddress(address: string): boolean {
  const ip = address.toLowerCase().replace(/^\[|\]$/g, '');
  if (isIP(ip) === 4) {
    const value = ipv4Number(ip);
    return PRIVATE_V4.some(([base, bits]) => Math.floor(value / 2 ** (32 - bits)) === Math.floor(ipv4Number(base) / 2 ** (32 - bits)));
  }
  if (isIP(ip) !== 6) return true;
  // IPv4-mapped / compatible forms (::ffff:127.0.0.1, ::ffff:7f00:1) are checked as IPv4.
  const mapped = /^(?:0*:)*:?ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) return isPrivateAddress(mapped[1]!);
  const hexMapped = /^(?:0*:)*:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip);
  if (hexMapped) {
    const high = parseInt(hexMapped[1]!, 16);
    const low = parseInt(hexMapped[2]!, 16);
    return isPrivateAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return ip === '::' || ip === '::1' || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip) || /^ff/.test(ip) ||
    /^64:ff9b:/.test(ip) || /^2001:db8:/.test(ip) || /^2001:0?:/.test(ip);
}

/**
 * Like assertSafeExternalUrl, and also resolves the host: a public name that points at a private
 * address (DNS rebinding, internal records) is refused. Use before any server-side fetch of a user URL.
 */
export async function assertPublicUrl(
  rawUrl: string,
  resolve: (host: string) => Promise<{ address: string }[]> = (host) => lookup(host, { all: true, verbatim: true }),
): Promise<{ safe: boolean; reason?: string }> {
  const basic = assertSafeExternalUrl(rawUrl);
  if (!basic.safe) return basic;
  const host = new URL(rawUrl).hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return basic;
  try {
    const addresses = await resolve(host);
    if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
      return { safe: false, reason: 'That link can\'t be used. Paste the public channel link.' };
    }
  } catch {
    // Fail closed: a name we cannot resolve now cannot be shown to be public. Resolution at check time
    // never stops DNS rebinding on its own, so a later server-side fetch must still pin or re-check the address.
    return { safe: false, reason: 'We couldn\'t reach that link. Check it and try again.' };
  }
  return basic;
}

/**
 * Hosts the worker may download recordings from (yt-dlp, ffmpeg). Anything else is refused before it is
 * stored, so a pasted link can never make the worker fetch an internal or arbitrary address.
 */
export const SOURCE_PLATFORM_HOSTS: readonly string[] = [
  'youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be',
  'twitch.tv', 'www.twitch.tv', 'm.twitch.tv',
  'kick.com', 'www.kick.com',
];

/** The object store's own hosts (S3_ENDPOINT and its browser/public variants), where uploaded sources live. */
export function storageSourceHosts(env: NodeJS.ProcessEnv = process.env): string[] {
  return ['S3_ENDPOINT', 'S3_BROWSER_ENDPOINT', 'S3_PUBLIC_ENDPOINT'].flatMap((name) => {
    try { return env[name]?.trim() ? [new URL(env[name]!.trim()).hostname.toLowerCase()] : []; } catch { return []; }
  });
}

/**
 * True for an https link (no credentials, no port) on a known platform host or the workspace's own
 * object store. Use before storing or downloading any recording URL.
 */
export function isAllowedSourceUrl(rawUrl: string, extraHosts: readonly string[] = storageSourceHosts()): boolean {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  return SOURCE_PLATFORM_HOSTS.includes(host) || extraHosts.includes(host);
}

const ROLE_DENIED_MESSAGE = "Your role in this workspace can't do this. Ask a workspace admin to change your role.";

/** Signed-in (or API key) caller whose role grants `permission`; sends 401/403 and returns null otherwise. */
export async function requirePermission(
  prisma: PrismaClient,
  request: FastifyRequest,
  reply: FastifyReply,
  permission: Permission,
): Promise<AuthContext | null> {
  const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
  if (!ctx) return null;
  if (!roleCan(ctx.workspaceRole, permission)) {
    void reply.status(403).send({ success: false, errorCode: 'FORBIDDEN', error: ROLE_DENIED_MESSAGE });
    return null;
  }
  return ctx;
}
