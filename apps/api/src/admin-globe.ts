/**
 * The live map's timeline: every event in the period, located or not, counted per UTC hour (24 hours) or per UTC day
 * (7 and 30 days). Used by GET /api/v1/admin/console/globe; kept apart so it can be tested without a database.
 */

export type GlobeEventKind = 'signup' | 'signin' | 'payment' | 'payment_failed' | 'refund';

export type GlobeEvent = { at: Date; kind: GlobeEventKind; amountCents?: number; currency?: string };

export type GlobePoint = {
  /** Start of the bucket, ISO 8601 in UTC. */
  start: string;
  signups: number;
  signIns: number;
  payments: number;
  failed: number;
  refunds: number;
  /** US dollar payments less US dollar refunds, in cents. Other currencies are not converted. */
  revenueCents: number;
};

const HOUR = 3_600_000;

export function globeTimeline(events: GlobeEvent[], now: Date, hours: number): { stepHours: number; points: GlobePoint[] } {
  const stepHours = hours <= 24 ? 1 : 24;
  const step = stepHours * HOUR;
  const end = now.getTime();
  const first = Math.floor((end - hours * HOUR) / step) * step;
  const count = Math.max(1, Math.ceil((end - first) / step));
  const points: GlobePoint[] = Array.from({ length: count }, (_, i) => ({
    start: new Date(first + i * step).toISOString(), signups: 0, signIns: 0, payments: 0, failed: 0, refunds: 0, revenueCents: 0,
  }));
  for (const event of events) {
    const index = Math.floor((event.at.getTime() - first) / step);
    const point = points[index];
    if (!point) continue;
    const usd = event.currency === 'USD' ? event.amountCents ?? 0 : 0;
    if (event.kind === 'signup') point.signups += 1;
    else if (event.kind === 'signin') point.signIns += 1;
    else if (event.kind === 'payment') { point.payments += 1; point.revenueCents += usd; }
    else if (event.kind === 'payment_failed') point.failed += 1;
    else { point.refunds += 1; point.revenueCents -= usd; }
  }
  return { stepHours, points };
}

/**
 * How many of the given times fall on each UTC day, for the last `days` days including today, oldest first.
 * Used by the admin Security and People pages for their daily bars.
 */
export function countPerDay(times: Date[], now: Date, days: number): Array<{ start: string; count: number }> {
  const day = 24 * HOUR;
  const today = Math.floor(now.getTime() / day) * day;
  const first = today - (days - 1) * day;
  const points = Array.from({ length: days }, (_, i) => ({ start: new Date(first + i * day).toISOString(), count: 0 }));
  for (const time of times) {
    const point = points[Math.floor((time.getTime() - first) / day)];
    if (point) point.count += 1;
  }
  return points;
}
