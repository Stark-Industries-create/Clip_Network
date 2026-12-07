/**
 * A channel or replay link pasted on the home page before sign-up. With the site and the app on separate hosts
 * (lib/hosts.ts) the home page cannot write the app's session storage, so the link travels in the sign-up URL
 * (`/register?link=…`) and is kept in the app's own session storage from there. Session storage survives the
 * Google sign-in round trip and the move to onboarding in the same tab; onboarding and the dashboard's paste
 * box read it from PENDING_LINK_KEY.
 */

export const PENDING_LINK_KEY = 'cn.pendingChannel';
export const PENDING_LINK_PARAM = 'link';

const MAX_LENGTH = 300;

/** A pasted link worth keeping: one token of text, at most 300 characters, that looks like a web address. */
export function parsePendingLink(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value || value.length > MAX_LENGTH || /\s/.test(value)) return null;
  // twitch.tv/name, https://www.youtube.com/@name, kick.com/name/videos/…, a Drive link…
  return /^(?:https?:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#]\S*)?$/i.test(value) ? value : null;
}

/** The app path that carries a pasted link through sign-up (or to the dashboard when signed in). */
export function withPendingLink(path: string, link: string): string {
  const value = parsePendingLink(link);
  if (!value) return path;
  return `${path}${path.includes('?') ? '&' : '?'}${PENDING_LINK_PARAM}=${encodeURIComponent(value)}`;
}

/**
 * On an app page opened with ?link=, keep the link in this host's session storage and take it out of the
 * address bar, so a reload or a shared URL does not carry it further.
 */
export function capturePendingLinkFromUrl(): void {
  try {
    const url = new URL(window.location.href);
    const raw = url.searchParams.get(PENDING_LINK_PARAM);
    if (raw === null) return;
    const link = parsePendingLink(raw);
    if (link) window.sessionStorage.setItem(PENDING_LINK_KEY, link);
    url.searchParams.delete(PENDING_LINK_PARAM);
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  } catch { /* storage blocked: the person pastes the link again */ }
}
