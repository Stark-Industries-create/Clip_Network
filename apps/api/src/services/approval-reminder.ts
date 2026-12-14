import type { PrismaClient } from '@prisma/client';
import { sendTransactionalEmail } from '../integrations/email.js';

/**
 * One reminder for approved waitlist people who have not created an account: 3 days after approval, once, never
 * again (docs/FUNNEL_PLAN.md, phase 2). Each entry is claimed by setting approvalReminderAt before the email goes,
 * so two upkeep workers never both send it. People approved more than 30 days ago are left alone.
 */
export const REMINDER_AFTER_MS = 3 * 24 * 3_600_000;
const GIVE_UP_AFTER_MS = 30 * 24 * 3_600_000;

type Send = typeof sendTransactionalEmail;

/** The reminder's words (also previewed in the admin Email page). */
export const APPROVAL_REMINDER_EMAIL = {
  headline: 'Your Clip Network spot is still waiting',
  message: 'You were let into the beta a few days ago. Create your workspace, paste one past stream and your first clip is made in minutes. This is the only reminder we will send.',
  actionLabel: 'Create my workspace',
  image: 'paste',
} as const;

export async function runApprovalReminders(prisma: PrismaClient, now = new Date(), send: Send = sendTransactionalEmail) {
  const due = await prisma.waitlistEntry.findMany({
    where: {
      status: 'APPROVED', approvalReminderAt: null,
      approvedAt: { lte: new Date(now.getTime() - REMINDER_AFTER_MS), gte: new Date(now.getTime() - GIVE_UP_AFTER_MS) },
    },
    select: { id: true, email: true, name: true },
    take: 200,
  });
  if (!due.length) return { reminded: 0 };
  const registered = new Set((await prisma.user.findMany({
    where: { email: { in: due.map((e) => e.email.toLowerCase()) } }, select: { email: true },
  })).map((u) => u.email.toLowerCase()));
  const appUrl = (process.env['PUBLIC_APP_URL'] ?? '').replace(/\/$/, '');
  let reminded = 0;
  for (const entry of due) {
    const claimed = await prisma.waitlistEntry.updateMany({ where: { id: entry.id, approvalReminderAt: null }, data: { approvalReminderAt: now } });
    // Already has an account (or another worker took it): marked, nothing sent.
    if (!claimed.count || registered.has(entry.email.toLowerCase())) continue;
    const sent = await send({
      to: entry.email,
      kind: 'ACTIVITY',
      ...(entry.name ? { recipientName: entry.name } : {}),
      ...APPROVAL_REMINDER_EMAIL,
      actionUrl: `${appUrl}/register?email=${encodeURIComponent(entry.email)}`,
    }).catch(() => ({ delivered: false }));
    if (sent.delivered) reminded += 1;
  }
  return { reminded };
}
