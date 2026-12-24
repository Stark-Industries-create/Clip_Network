import type { PrismaClient } from '@prisma/client';

/**
 * Sign-up checks that keep one person to one Free plan. They look only at the email address: many real people share a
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
