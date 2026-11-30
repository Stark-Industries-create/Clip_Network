import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildServer } from '../server.js';
import { base32Decode, base32Encode, hotp, otpauthUrl, totp, verifyTotp } from '../totp.js';

const DB_PATH = join(process.cwd(), 'data', 'test-session-cookie-2fa.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const APP_ORIGIN = 'https://app.clip.example';

describe('TOTP (RFC 6238 / RFC 4226)', () => {
  const rfcKey = Buffer.from('12345678901234567890', 'ascii');

  it('matches the RFC 4226 HOTP test values', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    expected.forEach((code, counter) => expect(hotp(rfcKey, counter)).toBe(code));
  });

  it('matches the RFC 6238 SHA-1 test vectors (8 digits)', () => {
    const vectors: [number, string][] = [
      [59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'],
      [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130'],
    ];
    for (const [seconds, code] of vectors) expect(totp(rfcKey, seconds * 1000, { digits: 8 })).toBe(code);
  });

  it('round-trips base32 and accepts one step of drift either way, nothing more', () => {
    expect(base32Encode(rfcKey)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ').equals(rfcKey)).toBe(true);
    const secret = base32Encode(rfcKey);
    const now = 1_700_000_000_000;
    const step = Math.floor(now / 30_000);
    expect(verifyTotp(secret, totp(rfcKey, now), now)).toBe(step);
    expect(verifyTotp(secret, totp(rfcKey, now - 30_000), now)).toBe(step - 1);
    expect(verifyTotp(secret, totp(rfcKey, now + 30_000), now)).toBe(step + 1);
    expect(verifyTotp(secret, totp(rfcKey, now + 60_000), now)).toBeNull();
    expect(verifyTotp(secret, totp(rfcKey, now), now, { afterStep: step })).toBeNull();
    expect(verifyTotp(secret, 'abc123', now)).toBeNull();
    expect(otpauthUrl(secret, 'a@b.c')).toBe(`otpauth://totp/Clip%20Network:a%40b.c?secret=${secret}&issuer=Clip+Network&algorithm=SHA1&digits=6&period=30`);
  });
});

describe('Cookie sessions, CSRF origin check and two-step sign-in', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;

  function sessionCookie(res: { headers: Record<string, unknown> }) {
    const raw = res.headers['set-cookie'];
    const all = Array.isArray(raw) ? raw as string[] : typeof raw === 'string' ? [raw] : [];
    return all.find((c) => c.startsWith('cn_session=')) ?? null;
  }
  const cookieHeader = (setCookie: string) => setCookie.split(';')[0]!;

  async function registerInBrowser(email: string) {
    const res = await app.inject({
      method: 'POST', url: '/api/v1/auth/register', headers: { origin: APP_ORIGIN },
      payload: { name: 'Cookie Person', email, password: 'Password123', workspaceName: 'Cookie Studio', termsAccepted: true },
    });
    expect(res.statusCode).toBe(201);
    return res;
  }

  beforeAll(async () => {
    vi.stubEnv('ENCRYPTION_MASTER_KEY', 'b'.repeat(64));
    vi.stubEnv('PUBLIC_APP_URL', APP_ORIGIN);
    rmSync(DB_PATH, { force: true });
    const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
    const schema = fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url));
    const sql = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema-datamodel', schema, '--script'],
      { encoding: 'utf8', env: { ...process.env, DATABASE_URL: DB_URL } });
    mkdirSync(dirname(DB_PATH), { recursive: true });
    const database = new DatabaseSync(DB_PATH);
    try { database.exec(sql); } finally { database.close(); }
    prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
    await prisma.$connect();
    app = buildServer(prisma);
    await app.ready();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('gives browsers an httpOnly cookie instead of a token, and the cookie signs requests in', async () => {
    const res = await registerInBrowser('cookie@example.com');
    expect(res.json().data.token).toBeUndefined();
    const set = sessionCookie(res)!;
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Lax/);
    expect(set).toMatch(/Path=\//);
    expect(set).toMatch(/Max-Age=604800/);
    expect(set).not.toMatch(/Secure/); // not production

    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookieHeader(set) } });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.user.email).toBe('cookie@example.com');

    // API clients (no Origin) still get the token in the body.
    const api = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'cookie@example.com', password: 'Password123' } });
    expect(typeof api.json().data.token).toBe('string');
  });

  it('allows credentialed CORS for the app origin only', async () => {
    const allowed = await app.inject({ method: 'OPTIONS', url: '/api/v1/auth/me', headers: { origin: APP_ORIGIN, 'access-control-request-method': 'GET' } });
    expect(allowed.headers['access-control-allow-origin']).toBe(APP_ORIGIN);
    expect(allowed.headers['access-control-allow-credentials']).toBe('true');
    const denied = await app.inject({ method: 'OPTIONS', url: '/api/v1/auth/me', headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' } });
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('keeps "keep me signed in" off as a browser-session cookie and on as a 30-day cookie', async () => {
    const short = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin: APP_ORIGIN },
      payload: { email: 'cookie@example.com', password: 'Password123', rememberMe: false } });
    expect(short.statusCode).toBe(200);
    expect(short.json().data.token).toBeUndefined();
    expect(sessionCookie(short)).not.toMatch(/Max-Age/);
    const long = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin: APP_ORIGIN },
      payload: { email: 'cookie@example.com', password: 'Password123', rememberMe: true } });
    expect(sessionCookie(long)).toMatch(/Max-Age=2592000/);
  });

  it('refuses cookie-authenticated writes from other origins, but not bearer requests', async () => {
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin: APP_ORIGIN },
      payload: { email: 'cookie@example.com', password: 'Password123' } });
    const cookie = cookieHeader(sessionCookie(login)!);
    const patch = (headers: Record<string, string>) => app.inject({ method: 'PATCH', url: '/api/v1/account/profile', headers, payload: { name: 'Renamed' } });

    const evil = await patch({ cookie, origin: 'https://evil.example' });
    expect(evil.statusCode).toBe(403);
    expect(evil.json().errorCode).toBe('CSRF_ORIGIN_REJECTED');
    expect((await patch({ cookie })).statusCode).toBe(403); // no Origin and no Referer
    expect((await patch({ cookie, referer: 'https://evil.example/page' })).statusCode).toBe(403);
    expect((await patch({ cookie, origin: APP_ORIGIN })).statusCode).toBe(200);
    expect((await patch({ cookie, referer: `${APP_ORIGIN}/settings/profile` })).statusCode).toBe(200);
    // Same origin as the API (both behind one proxy).
    expect((await patch({ cookie, origin: 'https://proxy.example', host: 'proxy.example' })).statusCode).toBe(200);
    // Reads are not checked.
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie, origin: 'https://evil.example' } })).statusCode).toBe(200);

    const api = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'cookie@example.com', password: 'Password123' } });
    expect((await patch({ authorization: `Bearer ${api.json().data.token}`, origin: 'https://evil.example' })).statusCode).toBe(200);
  });

  it('logout clears the cookie and revokes the session', async () => {
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin: APP_ORIGIN },
      payload: { email: 'cookie@example.com', password: 'Password123' } });
    const cookie = cookieHeader(sessionCookie(login)!);
    const out = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie, origin: APP_ORIGIN } });
    expect(out.statusCode).toBe(200);
    expect(sessionCookie(out)).toMatch(/^cn_session=;.*Max-Age=0/);
    const after = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
    expect(after.statusCode).toBe(401);
  });

  it('moves a token kept in localStorage by an older app into the cookie and retires the old token', async () => {
    const api = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'cookie@example.com', password: 'Password123' } });
    const legacy = { authorization: `Bearer ${api.json().data.token}` };
    const moved = await app.inject({ method: 'POST', url: '/api/v1/auth/session-cookie', headers: { ...legacy, origin: APP_ORIGIN } });
    expect(moved.statusCode).toBe(200);
    const set = sessionCookie(moved)!;
    expect(set).toMatch(/HttpOnly/);
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookieHeader(set) } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: legacy })).statusCode).toBe(401);
  });

  it('sets up two-step sign-in and asks for a code at login', async () => {
    const reg = await app.inject({ method: 'POST', url: '/api/v1/auth/register',
      payload: { name: 'Two Step', email: 'twostep@example.com', password: 'Password123', workspaceName: 'Two', termsAccepted: true } });
    const auth = { authorization: `Bearer ${reg.json().data.token}` };

    const setup = await app.inject({ method: 'POST', url: '/api/v1/auth/2fa/setup', headers: auth });
    expect(setup.statusCode).toBe(200);
    const { secret, otpauthUrl: url } = setup.json().data as { secret: string; otpauthUrl: string };
    expect(url).toContain(`secret=${secret}`);
    const stored = await prisma.user.findUniqueOrThrow({ where: { email: 'twostep@example.com' } });
    expect(stored.totpSecretEncrypted).toBeTruthy();
    expect(stored.totpSecretEncrypted).not.toContain(secret);
    const key = base32Decode(secret);
    const t0 = Date.now(); // codes are computed from one moment, so a step boundary mid-test cannot flip a result

    const wrong = await app.inject({ method: 'POST', url: '/api/v1/auth/2fa/confirm', headers: auth, payload: { code: totp(key, t0 + 5 * 60_000) } });
    expect(wrong.json().errorCode).toBe('INVALID_2FA_CODE');
    const confirm = await app.inject({ method: 'POST', url: '/api/v1/auth/2fa/confirm', headers: auth, payload: { code: totp(key, t0) } });
    expect(confirm.statusCode).toBe(200);
    const recoveryCodes = confirm.json().data.recoveryCodes as string[];
    expect(recoveryCodes).toHaveLength(10);
    const status = await app.inject({ method: 'GET', url: '/api/v1/auth/2fa/status', headers: auth });
    expect(status.json().data).toMatchObject({ enabled: true, recoveryCodesLeft: 10 });

    // The password alone no longer starts a session.
    const first = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin: APP_ORIGIN },
      payload: { email: 'twostep@example.com', password: 'Password123', rememberMe: true } });
    expect(first.statusCode).toBe(200);
    expect(first.json().data).toMatchObject({ twoFactorRequired: true });
    expect(first.json().data.token).toBeUndefined();
    expect(sessionCookie(first)).toBeNull();
    const challengeToken = first.json().data.challengeToken as string;

    const bad = await app.inject({ method: 'POST', url: '/api/v1/auth/2fa/login', headers: { origin: APP_ORIGIN }, payload: { challengeToken, code: '000000' } });
    expect(bad.statusCode).toBe(400);
    const forged = await app.inject({ method: 'POST', url: '/api/v1/auth/2fa/login', headers: { origin: APP_ORIGIN }, payload: { challengeToken: `${challengeToken}x`, code: totp(key) } });
    expect(forged.statusCode).toBe(401);
    // The confirm code's step is used up; the next step's code (within the drift window) works once.
    const replay = await app.inject({ method: 'POST', url: '/api/v1/auth/2fa/login', headers: { origin: APP_ORIGIN }, payload: { challengeToken, code: totp(key, t0) } });
    expect(replay.statusCode).toBe(400);
    const next = totp(key, t0 + 30_000);
    const ok = await app.inject({ method: 'POST', url: '/api/v1/auth/2fa/login', headers: { origin: APP_ORIGIN }, payload: { challengeToken, code: next } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.user.email).toBe('twostep@example.com');
    expect(ok.json().data.token).toBeUndefined();
    const set = sessionCookie(ok)!;
    expect(set).toMatch(/Max-Age=2592000/);
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookieHeader(set) } })).statusCode).toBe(200);
    const again = await app.inject({ method: 'POST', url: '/api/v1/auth/2fa/login', headers: { origin: APP_ORIGIN }, payload: { challengeToken, code: next } });
    expect(again.statusCode).toBe(400);

    // A recovery code works once.
    const viaRecovery = await app.inject({ method: 'POST', url: '/api/v1/auth/2fa/login', payload: { challengeToken, code: recoveryCodes[0]!.toUpperCase() } });
    expect(viaRecovery.statusCode).toBe(200);
    expect(viaRecovery.json().data.recoveryCodeUsed).toBe(true);
    expect((await app.inject({ method: 'POST', url: '/api/v1/auth/2fa/login', payload: { challengeToken, code: recoveryCodes[0] } })).statusCode).toBe(400);

    // Turning it off needs a code.
    const sessionAuth = { authorization: `Bearer ${viaRecovery.json().data.token}` };
    expect((await app.inject({ method: 'POST', url: '/api/v1/auth/2fa/disable', headers: sessionAuth, payload: { code: '123456' } })).statusCode).toBe(400);
    const off = await app.inject({ method: 'POST', url: '/api/v1/auth/2fa/disable', headers: sessionAuth, payload: { code: recoveryCodes[1] } });
    expect(off.statusCode).toBe(200);
    const plain = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'twostep@example.com', password: 'Password123' } });
    expect(typeof plain.json().data.token).toBe('string');
  });

  it('requires super admins to have two-step sign-in when REQUIRE_ADMIN_2FA is on', async () => {
    const reg = await app.inject({ method: 'POST', url: '/api/v1/auth/register',
      payload: { name: 'Admin Person', email: 'admin2fa@example.com', password: 'Password123', workspaceName: 'Admin', termsAccepted: true } });
    await prisma.user.update({ where: { email: 'admin2fa@example.com' }, data: { systemRole: 'SUPER_ADMIN', emailVerifiedAt: new Date() } });
    const auth = { authorization: `Bearer ${reg.json().data.token}` };

    vi.stubEnv('REQUIRE_ADMIN_2FA', 'false');
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/integrations', headers: auth })).statusCode).toBe(200);
    vi.stubEnv('REQUIRE_ADMIN_2FA', 'true');
    const blocked = await app.inject({ method: 'GET', url: '/api/v1/admin/integrations', headers: auth });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().errorCode).toBe('ADMIN_2FA_REQUIRED');
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/2fa/status', headers: auth })).json().data.requiredForAdmin).toBe(true);

    const setup = await app.inject({ method: 'POST', url: '/api/v1/auth/2fa/setup', headers: auth });
    const key = base32Decode(setup.json().data.secret);
    expect((await app.inject({ method: 'POST', url: '/api/v1/auth/2fa/confirm', headers: auth, payload: { code: totp(key) } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/integrations', headers: auth })).statusCode).toBe(200);
    vi.stubEnv('REQUIRE_ADMIN_2FA', 'false');
  });
});
