/**
 * A small, opt-in cache for a few GET requests that several parts of one page ask for at the same time: the
 * creators, the social accounts and the workspace's automation settings. Home, the Approval queue and the header
 * each loaded these on their own, so one page view sent the same request two or three times.
 *
 * Rules, so nothing shows stale data for long:
 * - Only paths in CACHEABLE are ever kept, whatever a caller asks. Clips, the publish queue and the monitor
 *   change while work runs and are never cached.
 * - An answer is kept for TTL_MS (10 s), and only when the request succeeded.
 * - Two identical requests made while the first is still on its way share that one request.
 * - Any change (POST, PATCH, PUT, DELETE) to a path under INVALIDATING clears every kept answer, because these
 *   resources feed each other (the automation settings count connected accounts, posting rules join creators
 *   and accounts). A request that was already on its way when the change happened is not kept.
 * - The key holds the sign-in and the workspace, and signing out clears everything (clearApiCache).
 */

export const TTL_MS = 10_000;

/** GET paths that may be cached (exact path, or the path followed by a query string). */
const CACHEABLE = ['/api/v1/creators', '/api/v1/social-accounts', '/api/v1/workspace/automation'];

/** A change to anything under these clears the cache. */
const INVALIDATING = ['/api/v1/creators', '/api/v1/social-accounts', '/api/v1/workspace', '/api/v1/routes'];

const under = (path: string, prefix: string) =>
  path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}?`);

/** Whether a GET to this path is allowed in the cache at all. Only the listed resources themselves, not sub-paths. */
export function isCacheablePath(path: string): boolean {
  return CACHEABLE.some((p) => path === p || path.startsWith(`${p}?`));
}

/** Whether a change sent to this path must clear the cache. */
export function invalidatesCache(method: string, path: string): boolean {
  return method.toUpperCase() !== 'GET' && INVALIDATING.some((p) => under(path, p));
}

type Entry<T> = { at: number; value: T };

const kept = new Map<string, Entry<unknown>>();
const inFlight = new Map<string, Promise<unknown>>();
// Bumped by every clear: an answer from a request started before a change is not kept, since it may predate it.
let generation = 0;

export function cacheKey(token: string | null | undefined, workspaceId: string | null | undefined, path: string): string {
  return `${token ?? ''}\u0000${workspaceId ?? ''}\u0000${path}`;
}

/**
 * Answers from the cache when a fresh answer is kept, joins a request already on its way, or runs `fetcher`.
 * `keep` decides whether an answer may be kept (failed requests are not).
 */
export async function cachedGet<T>(key: string, fetcher: () => Promise<T>, keep: (value: T) => boolean, now: () => number = Date.now): Promise<T> {
  const hit = kept.get(key) as Entry<T> | undefined;
  if (hit && now() - hit.at < TTL_MS) return hit.value;
  if (hit) kept.delete(key);
  const pending = inFlight.get(key) as Promise<T> | undefined;
  if (pending) return pending;
  const startedIn = generation;
  const request = fetcher().then((value) => {
    if (startedIn === generation && keep(value)) kept.set(key, { at: now(), value });
    return value;
  }).finally(() => {
    if (inFlight.get(key) === request) inFlight.delete(key);
  });
  inFlight.set(key, request);
  return request;
}

/** Forgets every kept answer and every shared request (after a change, on sign-out, on a workspace switch). */
export function clearApiCache(): void {
  generation += 1;
  kept.clear();
  inFlight.clear();
}
