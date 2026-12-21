import { apiRequest } from '@/lib/saas-types';

// GET /api/v1/marketing/placements (apps/api/src/marketing-routes.ts).
export interface Placements {
  announcement: { id: string; message: string; actionLabel: string | null; actionPath: string | null } | null;
  referralCardClosed: boolean;
}

export type PlacementAction = 'SEEN' | 'CLICKED' | 'DISMISSED';
export const REFERRAL_CARD = 'referral-card';
export const announcementPlacement = (id: string) => `announcement:${id}`;

const FRESH_MS = 60_000;
let shared: { token: string | null; at: number; promise: Promise<Placements | null> } | null = null;

/**
 * What the app shows this person: the in-app message and whether the referral card was closed. The banner and the
 * card ask at once on Home, so one request answers both for a minute.
 */
export function loadPlacements(token: string | null): Promise<Placements | null> {
  if (shared && shared.token === token && Date.now() - shared.at < FRESH_MS) return shared.promise;
  const promise = apiRequest<Placements>('/api/v1/marketing/placements', { token })
    .then((res) => (res.ok && res.json.data ? res.json.data : null))
    .catch(() => null);
  shared = { token, at: Date.now(), promise };
  return promise;
}

/** Forgets the shared answer, so a closed placement stays closed on the next page. */
export function forgetPlacements() {
  shared = null;
}

/** Records that this person saw, clicked or closed a placement. Best effort: a failure never blocks the page. */
export function trackPlacement(token: string | null, placement: string, action: PlacementAction) {
  if (action !== 'SEEN') forgetPlacements();
  void apiRequest('/api/v1/marketing/events', { method: 'POST', token, body: { placement, action }, keepalive: true }).catch(() => undefined);
}
