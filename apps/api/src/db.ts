import { createRequire } from 'node:module';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { withAuthCacheInvalidation } from './auth.js';

/**
 * Database connections per process. Prisma's default pool is 2 x the host's CPUs + 1, whatever the container
 * may use: on an 8-core host the API and one worker already held 35 of Postgres's 100 connections, so a few more
 * replicas failed with "too many clients". Each process now takes a fixed share (`DATABASE_POOL_SIZE`), so
 * capacity is planned: (API replicas x API pool) + (workers x worker pool) must stay under Postgres
 * `max_connections` minus a reserve for migrations and psql, or go through PgBouncer.
 *
 * Defaults: API 10 (a request holds a connection for a few milliseconds); worker WORKER_CONCURRENCY x 2 + 4
 * (each task keeps a lease heartbeat and its own queries; upkeep and the queue scan need a few more).
 */
export function poolSize(role: 'api' | 'worker', env: NodeJS.ProcessEnv = process.env) {
  const configured = Number(env['DATABASE_POOL_SIZE']);
  if (Number.isInteger(configured) && configured >= 1 && configured <= 200) return configured;
  if (role === 'api') return 10;
  const concurrency = Math.max(1, Number(env['WORKER_CONCURRENCY'] ?? 2) || 2);
  return Math.min(40, concurrency * 2 + 4);
}

/**
 * The `pg` pool for a PostgreSQL URL: at most `size` connections, waiting up to 20 s for a free one under load,
 * then failing the request. `connection_limit` and `pool_timeout` (seconds) in the URL, as Prisma 5 read them, still
 * win, and are taken out of the connection string because PostgreSQL does not know them. Pure.
 */
export function pgPoolConfig(url: string, size: number) {
  const parsed = new URL(url);
  const limit = Number(parsed.searchParams.get('connection_limit'));
  const timeout = Number(parsed.searchParams.get('pool_timeout'));
  parsed.searchParams.delete('connection_limit');
  parsed.searchParams.delete('pool_timeout');
  return {
    connectionString: parsed.href,
    max: Number.isInteger(limit) && limit >= 1 ? limit : size,
    connectionTimeoutMillis: (Number.isFinite(timeout) && timeout > 0 ? timeout : 20) * 1000,
  };
}

const require = createRequire(import.meta.url);

/**
 * A client for `url`: PostgreSQL through `pg`, SQLite (`file:` URLs, used by tests and local development) through
 * better-sqlite3, which is a development dependency and so is loaded only when asked for. A relative SQLite path is
 * relative to the working directory. Writes to sessions, users and memberships clear the session cache (auth.ts).
 */
export function prismaClientFor(url: string, size = 10) {
  if (/^postgres(ql)?:\/\//.test(url)) return withAuthCacheInvalidation(new PrismaClient({ adapter: new PrismaPg(pgPoolConfig(url, size)) }));
  if (url.startsWith('file:')) {
    const { PrismaBetterSqlite3 } = require('@prisma/adapter-better-sqlite3') as typeof import('@prisma/adapter-better-sqlite3');
    return withAuthCacheInvalidation(new PrismaClient({ adapter: new PrismaBetterSqlite3({ url }) }));
  }
  throw new Error('DATABASE_URL must be a postgresql:// or file: URL');
}

export function createPrismaClient(role: 'api' | 'worker') {
  const url = process.env['DATABASE_URL'];
  if (!url) throw new Error('DATABASE_URL is not set');
  return prismaClientFor(url, poolSize(role));
}
