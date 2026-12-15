import { percentile } from './stage-stats.js';

/**
 * Rolling request timings and sizes for this API process, per route template (`GET /api/v1/clips/:id`), never
 * per raw URL, so IDs and query strings cannot grow the key set. The last 200 requests per route are kept;
 * nothing about who asked (no body, IP or workspace) is stored. Stats reset when the process restarts.
 */
const SAMPLES = 200;
/** Past this many routes, anything new is counted under OTHER (a guard; real routes number far fewer). */
const MAX_ROUTES = 400;

interface RouteSamples { ms: number[]; resBytes: number[]; count: number; errors: number }
const routes = new Map<string, RouteSamples>();
const since = Date.now();

function push(list: number[], value: number) {
  list.push(value);
  if (list.length > SAMPLES) list.splice(0, list.length - SAMPLES);
}

/** The key for one request: method and route template; 404s and unmatched paths share one key. */
export function routeKey(method: string, template: string | undefined, status: number) {
  if (!template || status === 404) return `${method} (not found)`;
  return `${method} ${template}`;
}

export function recordRoute(key: string, ms: number, resBytes: number, status: number) {
  if (!Number.isFinite(ms) || ms < 0) return;
  let entry = routes.get(key);
  if (!entry) {
    if (routes.size >= MAX_ROUTES) return recordRoute('OTHER', ms, resBytes, status);
    entry = { ms: [], resBytes: [], count: 0, errors: 0 };
    routes.set(key, entry);
  }
  entry.count += 1;
  if (status >= 500) entry.errors += 1;
  push(entry.ms, ms);
  push(entry.resBytes, Number.isFinite(resBytes) && resBytes > 0 ? resBytes : 0);
}

/** Per route: requests seen, typical and slowest-5% time (ms), slowest-5% response size, and server errors. */
export function routeSummary() {
  return [...routes.entries()].map(([route, entry]) => {
    const ms = [...entry.ms].sort((a, b) => a - b);
    const bytes = [...entry.resBytes].sort((a, b) => a - b);
    return {
      route, count: entry.count,
      p50Ms: Math.round(percentile(ms, 50) ?? 0), p95Ms: Math.round(percentile(ms, 95) ?? 0),
      p95Bytes: percentile(bytes, 95) ?? 0,
      errorPct: entry.count ? Math.round((entry.errors / entry.count) * 1000) / 10 : 0,
    };
  }).sort((a, b) => b.p95Ms - a.p95Ms);
}

export function routeStatsSinceSec(now = Date.now()) {
  return Math.round((now - since) / 1000);
}

/** For tests. */
export function resetRouteStats() {
  routes.clear();
}
