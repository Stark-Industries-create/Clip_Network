import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { readCookie, setFlowCookie } from '../session-cookie.js';

/**
 * Sign-up checks that keep one person to one Free plan: the email address, an account this browser already used, and
 * several new accounts within a day from the same connection and the same browser version. Many real people share a
 * network address (homes, schools, phone networks), so that alone never refuses anyone.
 */

/** Well-known services that hand out inboxes for a few minutes. Subdomains count too. */
const THROWAWAY_DOMAINS = new Set([
  '10minutemail.com', '10minutemail.net', '20minutemail.com', '33mail.com', 'burnermail.io', 'byom.de', 'discard.email', 'dispostable.com',
  'dropmail.me', 'emailondeck.com', 'emailfake.com', 'fakeinbox.com', 'fakemail.net', 'getairmail.com', 'getnada.com', 'grr.la',
  'guerrillamail.biz', 'guerrillamail.com', 'guerrillamail.de', 'guerrillamail.info', 'guerrillamail.net', 'guerrillamail.org',
  'inboxkitten.com', 'mail-temp.com', 'mail.tm', 'mailcatch.com', 'maildrop.cc', 'mailinator.com', 'mailnesia.com', 'mailsac.com', 'minuteinbox.com',
  'mintemail.com', 'moakt.com', 'mohmal.com', 'mytemp.email', 'nada.email', 'sharklasers.com', 'spam4.me', 'spamgourmet.com', 'temp-mail.io',
  'temp-mail.org', 'tempail.com', 'tempinbox.com', 'tempmail.com', 'tempmail.dev', 'tempmail.net', 'tempmail.plus', 'tempmailo.com', 'tempr.email',
  'throwawaymail.com', 'trashmail.com', 'trashmail.de', 'yopmail.com', 'yopmail.fr', 'yopmail.net',
]);

const GMAIL_DOMAINS = ['gmail.com', 'googlemail.com'];

export function isThrowawayEmail(email: string) {
  const labels = (email.toLowerCase().split('@')[1] ?? '').split('.');
  return labels.some((_, i) => THROWAWAY_DOMAINS.has(labels.slice(i).join('.')));
}

/** The inbox a Gmail address delivers to: Gmail ignores dots and anything after a plus. Null for other providers. */
export function gmailInbox(email: string) {
  const [name = '', domain = ''] = email.trim().toLowerCase().split('@');
  if (!GMAIL_DOMAINS.includes(domain)) return null;
  return name.split('+')[0]!.replaceAll('.', '') || null;
}

/** Another account that already uses the same Gmail inbox under a different spelling. */
async function sameInboxExists(prisma: PrismaClient, email: string, verifiedOnly: boolean) {
  const inbox = gmailInbox(email);
  if (!inbox) return false;
  const users = await prisma.user.findMany({
    where: {
      email: { startsWith: inbox[0]! }, OR: GMAIL_DOMAINS.map((domain) => ({ email: { endsWith: `@${domain}` } })),
      ...(verifiedOnly ? { emailVerifiedAt: { not: null } } : {}),
    },
    select: { email: true },
  });
  return users.some((user) => gmailInbox(user.email) === inbox);
}

export const THROWAWAY_EMAIL_MESSAGE = 'Use an email address you keep. We send your clips and password resets there.';
export const SAME_INBOX_MESSAGE = 'You already have an account with this Gmail inbox. Log in with the spelling you used first, for example with or without dots.';

/**
 * Why this address cannot open a new account, or null when it can. With Google sign-in the person has proved the inbox
 * is theirs, so only a confirmed account counts there: nobody can block them by registering a variation first.
 */
export async function signupRefusal(prisma: PrismaClient, email: string, options: { google?: boolean } = {}) {
  if (isThrowawayEmail(email)) return { status: 400 as const, errorCode: 'EMAIL_NOT_ACCEPTED', error: THROWAWAY_EMAIL_MESSAGE };
  if (await sameInboxExists(prisma, email, Boolean(options.google))) return { status: 409 as const, errorCode: 'EMAIL_ALREADY_EXISTS', error: SAME_INBOX_MESSAGE };
  return null;
}

/** Remembers which account this browser signed in to last: `<user id>.<time>.<signature>`, for a year. */
const KNOWN_ACCOUNT_COOKIE = 'cn_known';
const KNOWN_ACCOUNT_SEC = 365 * 24 * 60 * 60;
const DAY_MS = 24 * 60 * 60 * 1000;
/** After an account is deleted, its browser can start a new one once that month's free clips would have come back. */
const DELETED_ACCOUNT_MS = 30 * DAY_MS;
/** New accounts one connection and browser version may make in a day before the next is refused. */
const ACCOUNTS_PER_DAY = 3;

const KNOWN_HELP = 'If someone else uses this browser, write to support@clipnetwork.io and we will help you.';
export const KNOWN_ACCOUNT_MESSAGE = `This browser already has a Clip Network account. Log in to it instead. ${KNOWN_HELP}`;
export const MANY_ACCOUNTS_MESSAGE = 'Several accounts were made from here today. Log in to one of them, or write to support@clipnetwork.io.';

function knownSignature(value: string) {
  const key = process.env['ENCRYPTION_MASTER_KEY']?.trim();
  return key ? createHmac('sha256', key).update(`known-account:v1:${value}`).digest('base64url') : null;
}

/** Call wherever a browser signs in or signs up. */
export function rememberAccount(reply: FastifyReply, userId: string, now = Date.now()) {
  const value = `${userId}.${now}`;
  const signature = knownSignature(value);
  if (signature) setFlowCookie(reply, KNOWN_ACCOUNT_COOKIE, `${value}.${signature}`, KNOWN_ACCOUNT_SEC);
}

function knownAccount(request: FastifyRequest) {
  const [userId, at, given] = readCookie(request, KNOWN_ACCOUNT_COOKIE)?.split('.') ?? [];
  const expected = userId && at && given ? knownSignature(`${userId}.${at}`) : null;
  if (!expected || given!.length !== expected.length || !timingSafeEqual(Buffer.from(given!), Buffer.from(expected))) return null;
  return { userId: userId!, at: Number(at) };
}

const LOOPBACK = /^(127\.|::1$|::ffff:127\.)/;

/**
 * Why this browser cannot open one more Free account, or null when it can. Someone invited to a team always can, and so
 * can a paying customer and our own staff.
 */
export async function repeatAccountRefusal(prisma: PrismaClient, request: FastifyRequest, email: string, now = new Date()) {
  if (await prisma.workspaceInvite.count({ where: { email, acceptedAt: null, expiresAt: { gt: now } } })) return null;
  const refusal = (error: string) => ({ status: 409 as const, errorCode: 'ACCOUNT_EXISTS_HERE', error });
  const known = knownAccount(request);
  if (known) {
    const user = await prisma.user.findUnique({
      where: { id: known.userId },
      select: { systemRole: true, memberships: { where: { role: 'OWNER' }, select: { workspaceId: true, workspace: { select: { planTier: true, subscriptionStatus: true, clipsUsedThisPeriod: true } } } } },
    });
    if (!user) return now.getTime() - known.at < DELETED_ACCOUNT_MS ? refusal(KNOWN_ACCOUNT_MESSAGE) : null;
    const paying = user.memberships.some(({ workspace }) => workspace.planTier !== 'FREE' && workspace.subscriptionStatus === 'ACTIVE');
    if (paying || user.systemRole === 'SUPER_ADMIN') return null;
    // An account that never made a clip (a mistyped address, a look around) has not used the Free plan.
    const used = user.memberships.some(({ workspace }) => workspace.clipsUsedThisPeriod > 0)
      || await prisma.clipJob.count({ where: { workspaceId: { in: user.memberships.map((m) => m.workspaceId) } } }) > 0;
    return used ? refusal(KNOWN_ACCOUNT_MESSAGE) : null;
  }
  const userAgent = request.headers['user-agent'];
  if (!userAgent || LOOPBACK.test(request.ip)) return null;
  const since = new Date(now.getTime() - DAY_MS);
  const recent = await prisma.session.findMany({
    where: { ipAddress: request.ip, userAgent, createdAt: { gte: since }, user: { createdAt: { gte: since } } },
    select: { userId: true }, distinct: ['userId'], take: ACCOUNTS_PER_DAY,
  });
  return recent.length >= ACCOUNTS_PER_DAY ? refusal(MANY_ACCOUNTS_MESSAGE) : null;
}
