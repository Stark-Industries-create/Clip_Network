/**
 * Waitlist invite links: clipnetwork.io/?ref=CODE (or any site page with ?ref=). The code is kept in this
 * browser so a visitor who lands on one page and joins from another still counts for the friend who shared
 * the link. The API ignores a code it does not know.
 */
const KEY = 'cn:waitlist-ref';
const CODE = /^[A-Za-z0-9]{6,16}$/;

/** Reads ?ref= from the current address and keeps it; returns the code to send with a waitlist join. */
export function rememberReferral(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const fromUrl = new URLSearchParams(window.location.search).get('ref')?.trim();
    if (fromUrl && CODE.test(fromUrl)) window.localStorage.setItem(KEY, fromUrl);
    const stored = window.localStorage.getItem(KEY) ?? undefined;
    return stored && CODE.test(stored) ? stored : undefined;
  } catch {
    return undefined;
  }
}

/** The invite link someone shares: the site's home page with their code. */
export function inviteLink(origin: string, code: string): string {
  return `${origin.replace(/\/$/, '')}/?ref=${encodeURIComponent(code)}`;
}
