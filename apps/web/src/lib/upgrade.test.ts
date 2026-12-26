import { describe, expect, it } from 'vitest';
import { checkoutHref, parsePlanParam, quotaLeft, resetDay, safeReturnPath, upgradeHref } from './upgrade';

describe('Upgrade links', () => {
  it('reads a paid plan from a pricing link in any case, and ignores Free and unknown plans', () => {
    expect(parsePlanParam('pro')).toBe('PRO');
    expect(parsePlanParam(' Starter ')).toBe('STARTER');
    expect(parsePlanParam('ENTERPRISE')).toBe('ENTERPRISE');
    expect(parsePlanParam('free')).toBeNull();
    expect(parsePlanParam('gold')).toBeNull();
    expect(parsePlanParam(null)).toBeNull();
  });

  it('sends a limit straight to the next plan up, and to the billing page on the top plan', () => {
    expect(checkoutHref('PRO')).toBe('/settings/billing?checkout=pro');
    expect(upgradeHref('FREE')).toBe('/settings/billing?checkout=starter');
    expect(upgradeHref(undefined)).toBe('/settings/billing?checkout=starter');
    expect(upgradeHref('STARTER')).toBe('/settings/billing?checkout=pro');
    expect(upgradeHref('PRO')).toBe('/settings/billing?checkout=enterprise');
    expect(upgradeHref('ENTERPRISE')).toBe('/settings/billing');
  });

  it('returns only to a clip, a replay or home after a platform sign-in', () => {
    expect(safeReturnPath('/clips/abc-123#where-it-posts')).toBe('/clips/abc-123#where-it-posts');
    expect(safeReturnPath('/replays/v_1')).toBe('/replays/v_1');
    expect(safeReturnPath('/dashboard')).toBe('/dashboard');
    expect(safeReturnPath('//evil.example/clips/x')).toBeNull();
    expect(safeReturnPath('https://evil.example')).toBeNull();
    expect(safeReturnPath('/clips/../settings')).toBeNull();
    expect(safeReturnPath('/settings/billing')).toBeNull();
    expect(safeReturnPath(null)).toBeNull();
  });
});

describe('quotaLeft', () => {
  it('counts clips and hours left and flags the last fifth', () => {
    expect(quotaLeft({ monthlyClipLimit: 10, clipsUsedThisPeriod: 8, monthlyAnalysisHours: 5, analysisHoursUsed: 1.26 }))
      .toEqual({ clips: 2, hours: 3.7, low: true, scarce: 'clips' });
  });

  it('never goes below zero and leaves hours out until they load', () => {
    expect(quotaLeft({ monthlyClipLimit: 10, clipsUsedThisPeriod: 14 })).toEqual({ clips: 0, hours: null, low: true, scarce: 'clips' });
    expect(quotaLeft({ monthlyClipLimit: 100, clipsUsedThisPeriod: 10 }).low).toBe(false);
  });

  it('flags hours running out while clips are left', () => {
    expect(quotaLeft({ monthlyClipLimit: 10, clipsUsedThisPeriod: 3, monthlyAnalysisHours: 2, analysisHoursUsed: 2 }))
      .toEqual({ clips: 7, hours: 0, low: true, scarce: 'hours' });
  });

  it('names the first of the next month, in UTC', () => {
    expect(resetDay(new Date('2026-12-31T23:59:00Z'))).toBe('1 January');
    expect(resetDay(new Date('2027-01-01T00:00:00Z'))).toBe('1 February');
  });
});
