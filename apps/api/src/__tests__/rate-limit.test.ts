import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { SharedRateLimiter } from '../services/rate-limit.js';

const DB_PATH = join(process.cwd(), 'data', 'test-rate-limit.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const MINUTE = 60_000;

describe('Shared rate limits', () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    rmSync(DB_PATH, { force: true });
    const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
    const schema = fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url));
    const sql = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema', schema, '--script'],
      { encoding: 'utf8', env: { ...process.env, DATABASE_URL: DB_URL } });
    mkdirSync(dirname(DB_PATH), { recursive: true });
    const database = new DatabaseSync(DB_PATH);
    try { database.exec(sql); } finally { database.close(); }
    prisma = prismaClientFor(DB_URL);
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('shares one budget between processes and does not count refused requests', async () => {
    let now = 10 * MINUTE; // the start of a window
    const clock = () => now;
    // Two API processes: two limiter objects over the same table.
    const first = new SharedRateLimiter(prisma, 'login', 3, MINUTE, clock);
    const second = new SharedRateLimiter(prisma, 'login', 3, MINUTE, clock);
    expect((await first.check('1.2.3.4')).allowed).toBe(true);
    expect((await second.check('1.2.3.4')).allowed).toBe(true);
    expect(await first.check('1.2.3.4')).toMatchObject({ allowed: true, remaining: 0 });
    const blocked = await second.check('1.2.3.4');
    expect(blocked).toMatchObject({ allowed: false, remaining: 0 });
    expect(blocked.retryAfterSec).toBe(60);
    // Hammering while blocked is not counted.
    for (let i = 0; i < 5; i += 1) expect((await first.check('1.2.3.4')).allowed).toBe(false);
    // Another key and another limiter name have their own budgets.
    expect((await first.check('5.6.7.8')).allowed).toBe(true);
    expect((await new SharedRateLimiter(prisma, 'signup', 3, MINUTE, clock).check('1.2.3.4')).allowed).toBe(true);

    // Halfway into the next window, half of the previous window's 3 still counts (1.5): one more fits.
    now += 1.5 * MINUTE;
    expect((await first.check('1.2.3.4')).allowed).toBe(true);
    const again = await second.check('1.2.3.4');
    expect(again.allowed).toBe(false);
    // Room appears once the carried-over share drops to 1: two thirds into the window, 10 s from now.
    expect(again.retryAfterSec).toBe(10);
    now += 10_000;
    expect((await second.check('1.2.3.4')).allowed).toBe(true);
    // Two windows later everything has faded.
    now += 2 * MINUTE;
    for (let i = 0; i < 3; i += 1) expect((await first.check('1.2.3.4')).allowed).toBe(true);
  });

  it('stores only hashed keys', async () => {
    await new SharedRateLimiter(prisma, 'email', 5, MINUTE).check('someone@example.test');
    const rows = await prisma.rateLimitBucket.findMany();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.key).toMatch(/^[0-9a-f]{64}$/);
      expect(row.key).not.toContain('example');
    }
  });

  it('falls back to this process when the database is unavailable', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const broken = { rateLimitBucket: { upsert: async () => { throw new Error('connection refused'); } } } as unknown as PrismaClient;
    const limiter = new SharedRateLimiter(broken, 'login', 2, MINUTE);
    expect((await limiter.check('k')).allowed).toBe(true);
    expect((await limiter.check('k')).allowed).toBe(true);
    expect((await limiter.check('k')).allowed).toBe(false);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('limits costly routes across API processes, per session', async () => {
    const [one, two] = [buildServer(prisma), buildServer(prisma)];
    await Promise.all([one.ready(), two.ready()]);
    try {
      const reg = await one.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
        name: 'Busy Owner', email: 'busy@limits.test', password: 'Password123', workspaceName: 'Busy Studio', termsAccepted: true,
      } });
      const headers = { authorization: `Bearer ${reg.json().data.token}` };
      // Exports allow 30 per 10 minutes per session, whichever process serves them.
      for (let i = 0; i < 30; i += 1) {
        const res = await (i % 2 ? two : one).inject({ method: 'GET', url: '/api/v1/analytics/export', headers });
        expect(res.statusCode).toBe(200);
      }
      const limited = await two.inject({ method: 'GET', url: '/api/v1/analytics/export', headers });
      expect(limited.statusCode).toBe(429);
      expect(limited.json()).toMatchObject({ success: false, errorCode: 'RATE_LIMITED' });
      expect(limited.json().error).toMatch(/^You're doing that too often\. Try again in \d+ (seconds|minutes)\.$/);
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
      // Other routes are not affected.
      expect((await one.inject({ method: 'GET', url: '/api/v1/analytics', headers })).statusCode).toBe(200);
    } finally {
      await Promise.all([one.close(), two.close()]);
    }
  });

  it('counts public routes per address, ignoring made-up credential headers', async () => {
    const app = buildServer(prisma);
    await app.ready();
    try {
      // Client errors allow 20 per 10 minutes; a fresh fake Authorization value on each request buys nothing.
      const send = (i: number) => app.inject({ method: 'POST', url: '/api/v1/client-errors',
        headers: { authorization: `Bearer fake-${i}`, 'x-api-key': `key-${i}` }, payload: { message: 'boom' } });
      for (let i = 0; i < 20; i += 1) expect((await send(i)).statusCode).not.toBe(429);
      expect((await send(20)).statusCode).toBe(429);
    } finally {
      await app.close();
    }
  });
});
