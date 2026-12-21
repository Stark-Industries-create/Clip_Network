import { describe, expect, it } from 'vitest';
import { countPerDay, globeTimeline } from '../admin-globe.js';

const now = new Date('2026-12-21T10:30:00Z');

describe('globeTimeline', () => {
  it('counts 24 hours per UTC hour, oldest first, ending with the current hour', () => {
    const { stepHours, points } = globeTimeline([], now, 24);
    expect(stepHours).toBe(1);
    expect(points[0]!.start).toBe('2026-12-20T10:00:00.000Z');
    expect(points.at(-1)!.start).toBe('2026-12-21T10:00:00.000Z');
    expect(points).toHaveLength(25);
  });

  it('counts 7 and 30 days per UTC day', () => {
    expect(globeTimeline([], now, 168).points.map((p) => p.start.slice(0, 10))).toEqual([
      '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21',
    ]);
    expect(globeTimeline([], now, 720).stepHours).toBe(24);
  });

  it('puts each event in its bucket and nets US dollar refunds against payments', () => {
    const { points } = globeTimeline([
      { at: new Date('2026-12-21T09:05:00Z'), kind: 'signup' },
      { at: new Date('2026-12-21T09:59:00Z'), kind: 'signin' },
      { at: new Date('2026-12-21T09:10:00Z'), kind: 'payment', amountCents: 2900, currency: 'USD' },
      { at: new Date('2026-12-21T09:20:00Z'), kind: 'payment', amountCents: 5000, currency: 'EUR' },
      { at: new Date('2026-12-21T09:30:00Z'), kind: 'refund', amountCents: 900, currency: 'USD' },
      { at: new Date('2026-12-21T09:40:00Z'), kind: 'payment_failed', amountCents: 2900, currency: 'USD' },
      { at: new Date('2026-12-01T00:00:00Z'), kind: 'signup' },
    ], now, 24);
    const hour = points.find((p) => p.start === '2026-12-21T09:00:00.000Z')!;
    expect(hour).toMatchObject({ signups: 1, signIns: 1, payments: 2, failed: 1, refunds: 1, revenueCents: 2000 });
    expect(points.reduce((sum, p) => sum + p.signups, 0)).toBe(1);
  });
});

describe('countPerDay', () => {
  it('counts the last N UTC days including today, oldest first, and ignores times outside them', () => {
    const points = countPerDay([
      new Date('2026-12-21T00:00:00Z'),
      new Date('2026-12-21T09:00:00Z'),
      new Date('2026-12-19T23:59:59Z'),
      new Date('2026-12-18T23:59:59Z'),
      new Date('2026-12-22T00:00:00Z'),
    ], now, 3);
    expect(points).toEqual([
      { start: '2026-12-19T00:00:00.000Z', count: 1 },
      { start: '2026-12-20T00:00:00.000Z', count: 0 },
      { start: '2026-12-21T00:00:00.000Z', count: 2 },
    ]);
  });
});
