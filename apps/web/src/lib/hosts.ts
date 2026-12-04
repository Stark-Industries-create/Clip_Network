/**
 * Two hosts in production: the public site (landing, product, pricing, docs, legal) on the apex domain and the
 * signed-in app (log in, sign-up, workspace, admin) on the app subdomain. Both are served by this one Next.js
 * app; middleware.ts sends a request on the wrong host to the right one, and links between the two halves are
 * absolute so they never rely on that redirect.
 *
 * NEXT_PUBLIC_SITE_URL and NEXT_PUBLIC_APP_URL are set at build time. With either one missing, or both on the
 * same origin (local development, the end-to-end stack), everything stays on one host and every helper here
 * returns the path unchanged.
 */

/** Pages that belong to the public site. Every other page belongs to the app. */
export const SITE_PAGES: ReadonlySet<string> = new Set(['/', '/product', '/pricing', '/docs', '/terms', '/privacy']);

export function isSitePath(pathname: string): boolean {
  return SITE_PAGES.has(pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname);
}

function toOrigin(raw: string | undefined): string | null {
  if (!raw?.trim()) return null;
  try {
    return new URL(raw.trim()).origin;
  } catch {
    return null;
  }
}

export type HostSplit = { site: string; app: string };

/** The two origins when the site and the app are on different hosts, else null. */
export function hostSplit(): HostSplit | null {
  // Written out in full so Next.js inlines the values into client and middleware bundles.
  const site = toOrigin(process.env.NEXT_PUBLIC_SITE_URL);
  const app = toOrigin(process.env.NEXT_PUBLIC_APP_URL);
  return site && app && site !== app ? { site, app } : null;
}

/** A link to a public-site page (path may carry ?query or #hash), absolute when the hosts are split. */
export function siteHref(path: string): string {
  const split = hostSplit();
  return split ? `${split.site}${path}` : path;
}

/** A link to an app page (log in, sign-up, workspace), absolute when the hosts are split. */
export function appHref(path: string): string {
  const split = hostSplit();
  return split ? `${split.app}${path}` : path;
}

/** Whichever of siteHref / appHref the path belongs to. */
export function hrefFor(path: string): string {
  const pathname = path.split(/[?#]/)[0] || '/';
  return isSitePath(pathname) ? siteHref(path) : appHref(path);
}
