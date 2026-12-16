import { apiRequest } from '@/lib/saas-types';

/**
 * Signed clip video links, shared by every part of the app that plays a clip (the review stage, the list
 * layout's inline player and the clip cards). Keeping one cache for the whole tab means a clip the review
 * queue prefetched plays at once, and two parts asking for the same clip at the same moment make one request.
 *
 * Signed links last 15 minutes on the server; a kept link is used for 10, so it never expires mid-play.
 * Clip ids are unique across workspaces, so the key does not need the workspace. The cache is still
 * cleared on sign-out and workspace switch, so nothing from an earlier session lingers in the tab.
 */
export const MEDIA_URL_FRESH_MS = 10 * 60_000;

const kept = new Map<string, { url: string; at: number }>();
const inFlight = new Map<string, Promise<string | null>>();
// Raised by clearMediaUrls, so an answer that lands after a clear is not stored for the new session.
let generation = 0;

/** The kept link for a clip while it is still fresh, without asking the server. */
export function peekMediaUrl(clipId: string): string | null {
  const hit = kept.get(clipId);
  if (!hit) return null;
  if (Date.now() - hit.at >= MEDIA_URL_FRESH_MS) {
    kept.delete(clipId);
    return null;
  }
  return hit.url;
}

/** A playable link for the clip, or null when it has no video (yet, or any more) or the request failed. */
export function getMediaUrl(token: string | null, clipId: string): Promise<string | null> {
  const fresh = peekMediaUrl(clipId);
  if (fresh) return Promise.resolve(fresh);
  if (!token) return Promise.resolve(null);
  const pending = inFlight.get(clipId);
  if (pending) return pending;
  const startedIn = generation;
  const request = apiRequest<{ signedUrl: string | null }>(`/api/v1/clips/${clipId}/media-url`, { token })
    .then((res) => {
      const url = res.ok ? res.json.data?.signedUrl ?? null : null;
      // A missing link is not kept: the clip may finish rendering a moment later, and the next ask should see it.
      if (url && startedIn === generation) kept.set(clipId, { url, at: Date.now() });
      return url;
    })
    .catch(() => null)
    .finally(() => {
      if (inFlight.get(clipId) === request) inFlight.delete(clipId);
    });
  inFlight.set(clipId, request);
  return request;
}

/** Start fetching links for clips about to be shown. Clips already kept or already being fetched are skipped. */
export function prefetchMediaUrls(token: string | null, clipIds: string[]): void {
  if (!token) return;
  for (const id of new Set(clipIds)) {
    if (peekMediaUrl(id) || inFlight.has(id)) continue;
    void getMediaUrl(token, id);
  }
}

/**
 * Forget one clip's kept link, so the next ask fetches a new one. The player calls this when the video fails to
 * load: a link can expire while a paused clip sits on the stage, and the browser's next range request is refused.
 * A request already on its way is left alone, since its answer is a new link anyway.
 */
export function dropMediaUrl(clipId: string): void {
  kept.delete(clipId);
}

/** Forget every kept link (sign-out, workspace switch, tests). */
export function clearMediaUrls(): void {
  generation += 1;
  kept.clear();
  inFlight.clear();
}
