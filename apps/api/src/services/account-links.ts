import type { PrismaClient } from '@prisma/client';
import { generateOpaqueToken, sha256Hex } from '../auth.js';
import { sendTransactionalEmail } from '../integrations/email.js';

/**
 * The two links an account can be sent: confirm the email address, and choose a new password. Each new link replaces
 * the one before it. Only its hash is stored. Used by the person's own requests and by support.
 */

type Account = { id: string; email: string; name: string };

const RESET_LINK_MS = 60 * 60_000;

const appUrl = () => process.env['PUBLIC_APP_URL']?.trim() || 'http://localhost:3100';

/** `sent` settles once the email provider answered; a caller that must not wait can ignore it. */
export async function newConfirmationLink(prisma: PrismaClient, user: Account) {
  const token = generateOpaqueToken(24);
  await prisma.user.update({ where: { id: user.id }, data: { emailVerificationToken: sha256Hex(token) } });
  const sent = sendTransactionalEmail({
    to: user.email, kind: 'VERIFY_EMAIL', recipientName: user.name, actionUrl: `${appUrl()}/verify-email?token=${encodeURIComponent(token)}`,
  });
  return { token, sent };
}

/** The link works for one hour. */
export async function newPasswordResetLink(prisma: PrismaClient, user: Account) {
  const token = generateOpaqueToken(24);
  await prisma.user.update({
    where: { id: user.id }, data: { passwordResetToken: sha256Hex(token), passwordResetExpiresAt: new Date(Date.now() + RESET_LINK_MS) },
  });
  const sent = sendTransactionalEmail({
    to: user.email, kind: 'PASSWORD_RESET', recipientName: user.name, actionUrl: `${appUrl()}/reset-password?token=${encodeURIComponent(token)}`,
  });
  return { token, sent };
}
