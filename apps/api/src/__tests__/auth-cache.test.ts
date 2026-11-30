import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildServer } from '../server.js';
import { authCacheMs } from '../auth.js';

/**
 * The session cache (auth.ts) must never let a revoked session, a suspended user or a removed membership through
 * in the process that made the change, and requests that arrive together must share one lookup.
 */
const DB_PATH = join(process.cwd(), 'data', 'test-auth-cache.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Session cache', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let sessionLookups = 0;

  async function signUp(email: string) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Cache Test', email, password: 'Password123', workspaceName: 'Cache Studio', termsAccepted: true,
    } });
    expect(res.statusCode).toBe(201);
    const data = res.json().data as { token: string; user: { id: string }; workspace: { id: string } };
    return { headers: { authorization: `Bearer ${data.token}` }, userId: data.user.id, workspaceId: data.workspace.id };
  }
  const me = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/api/v1/auth/me', headers });

  beforeAll(async () => {
    rmSync(DB_PATH, { force: true });
    const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
    const schema = fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url));
    const sql = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema-datamodel', schema, '--script'],
      { encoding: 'utf8', env: { ...process.env, DATABASE_URL: DB_URL } });
    mkdirSync(dirname(DB_PATH), { recursive: true });
    const database = new DatabaseSync(DB_PATH);
    try { database.exec(sql); } finally { database.close(); }
    prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
    // Counts the session lookups the API makes (registered before the cache's own middleware).
    prisma.$use(async (params, next) => {
      if (params.model === 'Session' && params.action === 'findUnique') sessionLookups++;
      return next(params);
    });
    await prisma.$connect();
    app = buildServer(prisma);
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('is on by default for a few seconds', () => {
    expect(authCacheMs({})).toBe(3000);
    expect(authCacheMs({ AUTH_CACHE_MS: '0' })).toBe(0);
    expect(authCacheMs({ AUTH_CACHE_MS: 'nonsense' })).toBe(3000);
  });

  it('makes one session lookup for requests that arrive together', async () => {
    const { headers } = await signUp('together@cache.test');
    sessionLookups = 0;
    const results = await Promise.all(Array.from({ length: 20 }, () => me(headers)));
    expect(results.every((res) => res.statusCode === 200)).toBe(true);
    expect(sessionLookups).toBe(1);
  });

  it('refuses a signed-out session at once', async () => {
    const { headers } = await signUp('signout@cache.test');
    expect((await me(headers)).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers })).statusCode).toBe(200);
    expect((await me(headers)).statusCode).toBe(401);
  });

  it('refuses a suspended user and a deleted session at once', async () => {
    const suspended = await signUp('suspended@cache.test');
    expect((await me(suspended.headers)).statusCode).toBe(200);
    await prisma.user.update({ where: { id: suspended.userId }, data: { status: 'SUSPENDED' } });
    expect((await me(suspended.headers)).statusCode).toBe(401);

    const revoked = await signUp('revoked@cache.test');
    expect((await me(revoked.headers)).statusCode).toBe(200);
    await prisma.session.deleteMany({ where: { userId: revoked.userId } });
    expect((await me(revoked.headers)).statusCode).toBe(401);
  });

  it('sees a membership removed by deleting its workspace (a cascade Prisma does not report)', async () => {
    const owner = await signUp('cascade@cache.test');
    expect((await me(owner.headers)).statusCode).toBe(200);
    await prisma.workspace.delete({ where: { id: owner.workspaceId } });
    expect((await me(owner.headers)).statusCode).toBe(401);
  });

  it('sees a role change at once', async () => {
    const owner = await signUp('role@cache.test');
    expect((await me(owner.headers)).json().data.workspaceRole).toBe('OWNER');
    await prisma.workspaceMember.updateMany({ where: { userId: owner.userId }, data: { role: 'VIEWER' } });
    expect((await me(owner.headers)).json().data.workspaceRole).toBe('VIEWER');
  });
});

describe('Database connection pools', () => {
  it('gives every process a fixed pool so replicas can be counted against max_connections', async () => {
    const { poolSize, withPoolLimits } = await import('../db.js');
    expect(poolSize('api', {})).toBe(10);
    expect(poolSize('worker', { WORKER_CONCURRENCY: '4' })).toBe(12);
    expect(poolSize('worker', { WORKER_CONCURRENCY: '100' })).toBe(40);
    expect(poolSize('api', { DATABASE_POOL_SIZE: '25' })).toBe(25);
    const url = new URL(withPoolLimits('postgresql://u:p@db:5432/app?sslmode=require', 10)!);
    expect(url.searchParams.get('connection_limit')).toBe('10');
    expect(url.searchParams.get('pool_timeout')).toBe('20');
    expect(url.searchParams.get('sslmode')).toBe('require');
    // An explicit limit in DATABASE_URL wins; SQLite (tests, local) is left alone.
    expect(new URL(withPoolLimits('postgresql://db/app?connection_limit=3', 10)!).searchParams.get('connection_limit')).toBe('3');
    expect(withPoolLimits('file:./dev.db', 10)).toBe('file:./dev.db');
  });
});
