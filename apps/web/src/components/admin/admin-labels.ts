import { humanize } from '@/lib/humanize';
import type { StatusTone } from '@/components/ui/status-badge';

/**
 * Plain words for the status codes the admin screens receive. Staff using admin are support and
 * operations people, so nothing here should read like a database value.
 */

const SUBSCRIPTION: Record<string, { label: string; tone: StatusTone }> = {
  ACTIVE: { label: 'Paid up', tone: 'success' },
  PAST_DUE: { label: 'Payment overdue', tone: 'danger' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
};

export function subscriptionLabel(status: string) {
  return SUBSCRIPTION[status] ?? { label: humanize(status), tone: 'neutral' as StatusTone };
}

/** A workspace's billing in one badge. Free is not "paid up", and neither is a paid plan nobody is charged for. */
export function workspaceBillingLabel(w: { planTier: string; subscriptionStatus: string; given?: boolean }): { label: string; tone: StatusTone } {
  if (w.subscriptionStatus === 'ACTIVE' && w.planTier === 'FREE') return { label: 'Free', tone: 'neutral' };
  if (w.given) return { label: 'Given, not charged', tone: 'info' };
  return subscriptionLabel(w.subscriptionStatus);
}

const ROLE: Record<string, string> = { SUPER_ADMIN: 'Company admin', USER: 'Customer' };
export function roleLabel(role: string) {
  return ROLE[role] ?? humanize(role);
}

const ACCOUNT: Record<string, { label: string; tone: StatusTone }> = {
  ACTIVE: { label: 'Can sign in', tone: 'success' },
  SUSPENDED: { label: 'Suspended', tone: 'danger' },
};
export function accountLabel(status: string) {
  return ACCOUNT[status] ?? { label: humanize(status), tone: 'neutral' as StatusTone };
}

const TICKET_STATUS: Record<string, { label: string; tone: StatusTone }> = {
  OPEN: { label: 'New', tone: 'warning' },
  IN_PROGRESS: { label: 'Working on it', tone: 'info' },
  RESOLVED: { label: 'Resolved', tone: 'success' },
};
export function ticketStatusLabel(status: string) {
  return TICKET_STATUS[status] ?? { label: humanize(status), tone: 'neutral' as StatusTone };
}

const PRIORITY: Record<string, { label: string; tone: StatusTone }> = {
  HIGH: { label: 'Urgent', tone: 'danger' },
  NORMAL: { label: 'Normal', tone: 'neutral' },
  LOW: { label: 'Low', tone: 'neutral' },
};
export function priorityLabel(priority: string) {
  return PRIORITY[priority] ?? { label: humanize(priority), tone: 'neutral' as StatusTone };
}

const INVOICE: Record<string, { label: string; tone: StatusTone }> = {
  PAID: { label: 'Paid', tone: 'success' },
  FAILED: { label: 'Payment failed', tone: 'danger' },
  REFUNDED: { label: 'Refunded', tone: 'neutral' },
};
export function invoiceLabel(status: string) {
  return INVOICE[status] ?? { label: humanize(status), tone: 'neutral' as StatusTone };
}

const BILLING_SOURCE: Record<string, string> = {
  CREEM: 'Creem',
  // Workspaces and payments from before the move to Creem.
  PADDLE: 'Paddle (earlier)',
  SANDBOX_WEBHOOK: 'Test payment',
};
export function billingSourceLabel(mode: string) {
  return BILLING_SOURCE[mode] ?? humanize(mode);
}

/** Plan tiers (FREE, STARTER, PRO, ENTERPRISE) as plan names. */
export function planLabel(tier: string | null | undefined) {
  return humanize(tier ?? '');
}
