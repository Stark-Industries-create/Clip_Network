import { describe, expect, it } from 'vitest';
import { clippingPay } from './clipping-pay';

const base = { views: 50_000, ratePer1000: 1, feePercent: 10, minPayout: 2, maxPayout: 200, clipsPerMonth: 20 };

describe('clippingPay', () => {
  it('pays views times the rate, less the fee', () => {
    const r = clippingPay(base);
    expect(r.earned).toBe(50);
    expect(r.fee).toBe(5);
    expect(r.paid).toBe(45);
    expect(r.monthly).toBe(900);
    expect(r.hitCap).toBe(false);
    expect(r.belowMin).toBe(false);
    expect(r.viewsToCap).toBe(200_000);
  });

  it('stops at the maximum payout per clip before taking the fee', () => {
    const r = clippingPay({ ...base, views: 500_000 });
    expect(r.earned).toBe(500);
    expect(r.capped).toBe(200);
    expect(r.paid).toBe(180);
    expect(r.hitCap).toBe(true);
  });

  it('pays nothing below the minimum payout per clip', () => {
    const r = clippingPay({ ...base, views: 1_500 });
    expect(r.paid).toBe(0);
    expect(r.belowMin).toBe(true);
    expect(r.monthly).toBe(0);
  });

  it('treats blank, negative and missing limits as none', () => {
    const r = clippingPay({ views: 10_000, ratePer1000: 2, feePercent: Number.NaN, minPayout: -1, maxPayout: 0, clipsPerMonth: 2.7 });
    expect(r.paid).toBe(20);
    expect(r.monthly).toBe(40);
    expect(r.viewsToCap).toBeNull();
  });
});
