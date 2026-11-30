import { PrismaClient } from '@prisma/client';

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

/** `url` with `connection_limit` (and a pool timeout) for PostgreSQL; other URLs (SQLite in tests) unchanged. Pure. */
export function withPoolLimits(url: string | undefined, size: number) {
  if (!url || !/^postgres(ql)?:\/\//.test(url)) return url;
  const parsed = new URL(url);
  if (!parsed.searchParams.has('connection_limit')) parsed.searchParams.set('connection_limit', String(size));
  // Wait up to 20 s for a free connection under load instead of Prisma's 10 s, then fail the request.
  if (!parsed.searchParams.has('pool_timeout')) parsed.searchParams.set('pool_timeout', '20');
  return parsed.href;
}

export function createPrismaClient(role: 'api' | 'worker') {
  const url = withPoolLimits(process.env['DATABASE_URL'], poolSize(role));
  return url ? new PrismaClient({ datasources: { db: { url } } }) : new PrismaClient();
}
