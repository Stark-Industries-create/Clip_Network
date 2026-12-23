/**
 * The whole path from the waitlist to paying, for the admin analytics page (docs/FUNNEL_PLAN.md, "The numbers to
 * move"). Two cohorts, both limited to the chosen period:
 *
 * - Waitlist: people who joined in the period, and how many confirmed their email, were approved and created an
 *   account (any time since).
 * - Accounts: people who signed up in the period, and how many played a clip within 24 hours (activation, the
 *   same definition as services/retention-metrics.ts), switched on auto-clip within 7 days, hit a plan limit,
 *   started a checkout and paid.
 *
 * Both are also split by where the person first came from (services/signup-attribution.ts). Pure, so the
 * definitions are tested without a database (journey-funnel.test.ts).
 */

/** What visitors do on the public pages before they have an account (public-steps-routes.ts), in order. */
export const SITE_STEPS = ['SITE_VISITED', 'LINK_PASTED', 'MOMENTS_SHOWN', 'SIGNUP_OPENED'] as const;
export type SiteStep = (typeof SITE_STEPS)[number];

/**
 * The public site part of the path. Accounts are only those created since counting began, so a period that started
 * before then does not show more accounts than visits. Null when nothing was counted in the period.
 */
export function siteJourney(counts: Partial<Record<SiteStep, number>>, since: Date | null, accountsSince: number): SiteJourney | null {
  if (!since) return null;
  const of = (step: SiteStep) => counts[step] ?? 0;
  return {
    since: since.toISOString(),
    steps: [
      { step: 'Visited the site', count: of('SITE_VISITED') },
      { step: 'Pasted a link', count: of('LINK_PASTED') },
      { step: 'Saw their moments', count: of('MOMENTS_SHOWN') },
      { step: 'Opened sign-up', count: of('SIGNUP_OPENED') },
      { step: 'Created an account', count: accountsSince },
    ],
  };
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface JourneyInput {
  entries: { email: string; source: string | null; createdAt: Date; confirmedAt: Date | null; approvedAt: Date | null }[];
  /** Every registered email (any time), to tell which waitlist entries became accounts. */
  registeredEmails: ReadonlySet<string>;
  users: { email: string; createdAt: Date; source: string | null; workspaceId: string | null }[];
  plays: { workspaceId: string; at: Date }[];
  monitoring: { workspaceId: string; at: Date }[];
  limits: { workspaceId: string }[];
  checkouts: { workspaceId: string }[];
  /** Workspaces that pay now or recorded a SUBSCRIPTION_ACTIVATED event. */
  paidWorkspaceIds: ReadonlySet<string>;
}

export interface JourneyStep { step: string; count: number }
export interface JourneySourceRow { source: string; joined: number; accounts: number; activated: number; paid: number }
export interface SiteJourney { since: string; steps: JourneyStep[] }
export interface JourneyReport {
  waitlist: JourneyStep[];
  accounts: JourneyStep[];
  bySource: JourneySourceRow[];
}

/** "/guides/x?y#end" and "/guides/x/" as "/guides/x"; nothing as "Unknown". */
export function sourceLabel(source: string | null | undefined): string {
  const path = source?.trim().split(/[?#]/)[0] ?? '';
  if (!path) return 'Unknown';
  return path.length > 1 ? path.replace(/\/$/, '') : path;
}

function earliestBy(rows: readonly { workspaceId: string; at: Date }[]) {
  const map = new Map<string, number[]>();
  for (const row of rows) {
    const list = map.get(row.workspaceId);
    if (list) list.push(row.at.getTime()); else map.set(row.workspaceId, [row.at.getTime()]);
  }
  return map;
}

export function computeJourney(input: JourneyInput): JourneyReport {
  const plays = earliestBy(input.plays);
  const monitoring = earliestBy(input.monitoring);
  const limited = new Set(input.limits.map((row) => row.workspaceId));
  const checkedOut = new Set(input.checkouts.map((row) => row.workspaceId));
  const within = (times: number[] | undefined, start: number, span: number) =>
    (times ?? []).some((t) => t >= start && t - start <= span);

  const sources = new Map<string, JourneySourceRow>();
  const row = (source: string | null) => {
    const label = sourceLabel(source);
    const found = sources.get(label);
    if (found) return found;
    const fresh = { source: label, joined: 0, accounts: 0, activated: 0, paid: 0 };
    sources.set(label, fresh);
    return fresh;
  };

  const waitlist = { joined: 0, confirmed: 0, approved: 0, registered: 0 };
  for (const entry of input.entries) {
    waitlist.joined++;
    row(entry.source).joined++;
    if (entry.confirmedAt) waitlist.confirmed++;
    if (entry.approvedAt) waitlist.approved++;
    if (input.registeredEmails.has(entry.email.toLowerCase())) waitlist.registered++;
  }

  const accounts = { created: 0, activated: 0, autoClip: 0, limit: 0, checkout: 0, paid: 0 };
  for (const user of input.users) {
    accounts.created++;
    const bucket = row(user.source);
    bucket.accounts++;
    const ws = user.workspaceId;
    if (!ws) continue;
    const start = user.createdAt.getTime();
    if (within(plays.get(ws), start, DAY)) { accounts.activated++; bucket.activated++; }
    if (within(monitoring.get(ws), start, 7 * DAY)) accounts.autoClip++;
    if (limited.has(ws)) accounts.limit++;
    if (checkedOut.has(ws)) accounts.checkout++;
    if (input.paidWorkspaceIds.has(ws)) { accounts.paid++; bucket.paid++; }
  }

  return {
    waitlist: [
      { step: 'Joined the waitlist', count: waitlist.joined },
      { step: 'Confirmed their email', count: waitlist.confirmed },
      { step: 'Approved', count: waitlist.approved },
      { step: 'Created an account', count: waitlist.registered },
    ],
    accounts: [
      { step: 'Created an account', count: accounts.created },
      { step: 'Played a clip within 24 h', count: accounts.activated },
      { step: 'Auto-clip on within 7 days', count: accounts.autoClip },
      { step: 'Hit a plan limit', count: accounts.limit },
      { step: 'Started checkout', count: accounts.checkout },
      { step: 'Paying', count: accounts.paid },
    ],
    bySource: [...sources.values()]
      .sort((a, b) => b.accounts - a.accounts || b.joined - a.joined || a.source.localeCompare(b.source))
      .slice(0, 15),
  };
}
