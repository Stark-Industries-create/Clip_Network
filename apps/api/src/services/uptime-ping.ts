import { stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';

/**
 * Heartbeat to an external uptime monitor (healthchecks.io, Better Stack, Cronitor...): when
 * HEALTHCHECK_PING_URL is set, the worker requests it every HEALTHCHECK_PING_INTERVAL_MS (default 5 minutes),
 * but only while it is healthy: its loop wrote the heartbeat file recently (the same check as the Docker
 * health check, and that file is only written after the database accepted the heartbeat row) and the database
 * answers now. A stuck or disconnected worker stops pinging, and the monitor alerts when pings stop.
 */

export const HEARTBEAT_FILE = join(tmpdir(), 'clip-network-worker-heartbeat');

/** How old the heartbeat file may be: the Docker health check's limit. */
export function heartbeatMaxAgeMs(env: NodeJS.ProcessEnv = process.env) {
  return Math.max(600_000, 3 * (Number(env['CHANNEL_MONITOR_INTERVAL_MS'] ?? 300_000) || 300_000));
}

export interface UptimePingDeps {
  url: string;
  prisma: Pick<PrismaClient, '$queryRaw'>;
  fetcher?: typeof fetch;
  /** Milliseconds since the loop last wrote its heartbeat; null when it never did. */
  heartbeatAgeMs?: () => Promise<number | null>;
  maxAgeMs?: number;
}

async function fileAgeMs() {
  try {
    return Date.now() - (await stat(HEARTBEAT_FILE)).mtimeMs;
  } catch {
    return null;
  }
}

/** One check: pings and returns 'PINGED', or says why it did not. Never throws. */
export async function pingIfHealthy(deps: UptimePingDeps): Promise<'PINGED' | 'LOOP_STALE' | 'DATABASE_DOWN' | 'PING_FAILED'> {
  const age = await (deps.heartbeatAgeMs ?? fileAgeMs)();
  if (age === null || age > (deps.maxAgeMs ?? heartbeatMaxAgeMs())) return 'LOOP_STALE';
  try {
    await deps.prisma.$queryRaw`SELECT 1`;
  } catch {
    return 'DATABASE_DOWN';
  }
  try {
    const res = await (deps.fetcher ?? fetch)(deps.url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(10_000) });
    return res.ok ? 'PINGED' : 'PING_FAILED';
  } catch {
    return 'PING_FAILED';
  }
}

/** Starts the pings when HEALTHCHECK_PING_URL is set. Returns a stop function. */
export function startUptimePings(prisma: PrismaClient, log: (event: Record<string, unknown>) => void, env: NodeJS.ProcessEnv = process.env) {
  const raw = env['HEALTHCHECK_PING_URL']?.trim();
  if (!raw) return () => undefined;
  let url: URL;
  try {
    url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('protocol');
  } catch {
    console.warn('HEALTHCHECK_PING_URL is not a valid http(s) URL; uptime pings are off.');
    return () => undefined;
  }
  const everyMs = Math.max(60_000, Number(env['HEALTHCHECK_PING_INTERVAL_MS'] ?? 300_000) || 300_000);
  let last: string | undefined;
  const tick = async () => {
    const outcome = await pingIfHealthy({ url: url.href, prisma });
    // Logged only when it changes, so a healthy worker does not fill the log.
    if (outcome !== last) log({ event: 'UPTIME_PING', outcome, host: url.host });
    last = outcome;
  };
  const first = setTimeout(() => void tick(), 30_000);
  const timer = setInterval(() => void tick(), everyMs);
  first.unref();
  timer.unref();
  log({ event: 'UPTIME_PINGS_ON', host: url.host, everyMs });
  return () => { clearTimeout(first); clearInterval(timer); };
}
