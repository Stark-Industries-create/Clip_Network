import type { PrismaClient } from '@prisma/client';

/**
 * Where a new account came from, so the funnel can be read by source (admin analytics) and search pages judged by
 * the accounts and payments they bring, not their visits.
 *
 * The web middleware sets a first-party cookie on the first public page someone opens (apps/web/src/middleware.ts):
 * the page, the site that sent them, any utm_* values and an invite code from ?ref=. It is shared with the app
 * host, so sign-up (password or Google) reads it here. A waitlist entry for the same email fills what the cookie
 * lacks: the page its form was on and the invite link that brought the person.
 */
export const ATTRIBUTION_COOKIE = 'cn_src';

export interface Attribution {
  signupSource: string | null;
  signupReferrer: string | null;
  signupUtm: string | null;
  signupInvite: string | null;
}

const UTM_KEYS = ['source', 'medium', 'campaign', 'term', 'content'] as const;

function clean(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  // Printable ASCII only: these values come from a cookie anyone can set and end up in admin tables.
  const text = value.replace(/[^\x20-\x7E]/g, '').trim().slice(0, max);
  return text || null;
}

/** A site path without its query or hash ("/guides/x?y#z" becomes "/guides/x"); anything else is dropped. */
export function cleanPath(value: unknown): string | null {
  const text = clean(value, 300);
  if (!text?.startsWith('/') || text.startsWith('//')) return null;
  const path = text.split(/[?#]/)[0]!.slice(0, 200);
  return path.length > 1 ? path.replace(/\/$/, '') : path;
}

function cookieValue(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return null;
}

/** The cookie's fields, each checked and capped; an unreadable cookie gives all nulls. */
export function parseAttributionCookie(cookieHeader: string | undefined): Attribution {
  const empty: Attribution = { signupSource: null, signupReferrer: null, signupUtm: null, signupInvite: null };
  const raw = cookieValue(cookieHeader, ATTRIBUTION_COOKIE);
  if (!raw || raw.length > 2000) return empty;
  let data: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(decodeURIComponent(raw));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
    data = parsed as Record<string, unknown>;
  } catch {
    return empty;
  }
  const utm: Record<string, string> = {};
  const utmIn = data['u'] && typeof data['u'] === 'object' ? data['u'] as Record<string, unknown> : {};
  for (const key of UTM_KEYS) {
    const value = clean(utmIn[key], 100);
    if (value) utm[key] = value;
  }
  const referrer = clean(data['r'], 100)?.toLowerCase() ?? null;
  const invite = clean(data['i'], 16)?.toUpperCase() ?? null;
  return {
    signupSource: cleanPath(data['p']),
    signupReferrer: referrer && /^[a-z0-9.-]+$/.test(referrer) ? referrer : null,
    signupUtm: Object.keys(utm).length ? JSON.stringify(utm) : null,
    signupInvite: invite && /^[A-Z0-9]+$/.test(invite) ? invite : null,
  };
}

/** The attribution to store on a new user: the cookie first, then the waitlist entry for that email. */
export async function signupAttribution(prisma: PrismaClient, email: string, cookieHeader: string | undefined): Promise<Attribution> {
  const fromCookie = parseAttributionCookie(cookieHeader);
  const entry = await prisma.waitlistEntry.findUnique({
    where: { email: email.trim().toLowerCase() },
    select: { source: true, referredById: true },
  });
  let invite = fromCookie.signupInvite;
  if (entry?.referredById) {
    const referrer = await prisma.waitlistEntry.findUnique({ where: { id: entry.referredById }, select: { referralCode: true } });
    invite = referrer?.referralCode ?? invite;
  }
  return {
    ...fromCookie,
    signupSource: fromCookie.signupSource ?? cleanPath(entry?.source),
    signupInvite: invite,
  };
}
