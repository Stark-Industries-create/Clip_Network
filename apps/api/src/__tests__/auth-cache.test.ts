import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { authCacheMs, authWriteUser } from '../auth.js';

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
    const sql = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema', schema, '--script'],
      { encoding: 'utf8', env: { ...process.env, DATABASE_URL: DB_URL } });
    mkdirSync(dirname(DB_PATH), { recursive: true });
    const database = new DatabaseSync(DB_PATH);
    try { database.exec(sql); } finally { database.close(); }
    // Counts the session lookups the API makes.
    prisma = prismaClientFor(DB_URL).$extends({
      query: { session: { async findUnique({ args, query }) { sessionLookups++; return query(args); } } },
    }) as unknown as PrismaClient;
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

  it('keeps other people\'s lookups when someone else signs in or changes their account', async () => {
    const first = await signUp('stays@cache.test');
    expect((await me(first.headers)).statusCode).toBe(200);
    const second = await signUp('other@cache.test');
    await prisma.user.update({ where: { id: second.userId }, data: { name: 'Renamed' } });
    sessionLookups = 0;
    expect((await me(first.headers)).statusCode).toBe(200);
    expect(sessionLookups).toBe(0);
  });

  it('knows which user a write to an auth table affects', () => {
    expect(authWriteUser('Session', 'create', { data: { userId: 'u1' } })).toBe('none');
    expect(authWriteUser('User', 'create', { data: { email: 'a@b.c' } })).toBe('none');
    expect(authWriteUser('User', 'update', { where: { id: 'u1' }, data: {} })).toEqual({ userId: 'u1' });
    expect(authWriteUser('Session', 'deleteMany', { where: { userId: 'u1' } })).toEqual({ userId: 'u1' });
    expect(authWriteUser('WorkspaceMember', 'update', { where: { workspaceId_userId: { workspaceId: 'w', userId: 'u1' } } })).toEqual({ userId: 'u1' });
    expect(authWriteUser('WorkspaceMember', 'create', { data: { userId: 'u1', workspaceId: 'w' } })).toEqual({ userId: 'u1' });
    // Anything that does not name exactly one user clears every lookup.
    expect(authWriteUser('Session', 'delete', { where: { tokenHash: 'h' } })).toBe('all');
    expect(authWriteUser('User', 'updateMany', { where: { status: 'ACTIVE' } })).toBe('all');
    expect(authWriteUser('WorkspaceMember', 'deleteMany', { where: { userId: { in: ['a', 'b'] } } })).toBe('all');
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
    const { poolSize, pgPoolConfig } = await import('../db.js');
    expect(poolSize('api', {})).toBe(10);
    expect(poolSize('worker', { WORKER_CONCURRENCY: '4' })).toBe(12);
    expect(poolSize('worker', { WORKER_CONCURRENCY: '100' })).toBe(40);
    expect(poolSize('api', { DATABASE_POOL_SIZE: '25' })).toBe(25);
    const pool = pgPoolConfig('postgresql://u:p@db:5432/app?sslmode=require', 10);
    expect(pool).toMatchObject({ max: 10, connectionTimeoutMillis: 20_000 });
    expect(new URL(pool.connectionString).searchParams.get('sslmode')).toBe('require');
    // An explicit limit or wait in DATABASE_URL wins, and is not sent to PostgreSQL.
    const explicit = pgPoolConfig('postgresql://db/app?connection_limit=3&pool_timeout=5', 10);
    expect(explicit).toMatchObject({ max: 3, connectionTimeoutMillis: 5_000 });
    expect(new URL(explicit.connectionString).search).toBe('');
  });
});
