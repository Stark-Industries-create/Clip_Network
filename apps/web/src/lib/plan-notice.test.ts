import { describe, expect, it } from 'vitest';
import { FALLBACK_PLANS } from '@/components/home/fallback-plans';
import type { SaasWorkspace } from '@/lib/saas-types';
import { planNotice } from './plan-notice';

const now = new Date('2026-12-26T10:00:00Z');
const workspace = (over: Partial<SaasWorkspace>) => ({
  id: 'w1', name: 'W', slug: 'w', planTier: 'FREE', subscriptionStatus: 'ACTIVE', billingProviderMode: 'CREEM',
  monthlyClipLimit: 10, clipsUsedThisPeriod: 3, primaryPlatform: 'TWITCH', ...over,
}) as SaasWorkspace;

describe('planNotice', () => {
  it('stays quiet while there are clips left and nothing changes', () => {
    expect(planNotice(workspace({}), FALLBACK_PLANS, now)).toBeNull();
    expect(planNotice(null, FALLBACK_PLANS, now)).toBeNull();
  });

  it('offers the next plan once the clips are used, with the day they come back', () => {
    const notice = planNotice(workspace({ clipsUsedThisPeriod: 10, planChangesAt: '2027-01-01T00:00:00Z' }), FALLBACK_PLANS, now);
    expect(notice?.message).toContain('January 1');
    expect(notice?.message).toContain('100 clips a month for $29');
    expect(notice?.href).toBe('/settings/billing?checkout=starter');
    expect(planNotice(workspace({ planTier: 'STARTER', monthlyClipLimit: 100, clipsUsedThisPeriod: 100 }), FALLBACK_PLANS, now)?.actionLabel).toBe('Get Pro');
    expect(planNotice(workspace({ planTier: 'ENTERPRISE', monthlyClipLimit: 1500, clipsUsedThisPeriod: 1500 }), FALLBACK_PLANS, now)).toBeNull();
  });

  it('tells early Free workspaces what changes until the day it does', () => {
    const early = workspace({ planChangesAt: '2027-01-01T00:00:00Z' });
    expect(planNotice(early, FALLBACK_PLANS, now)?.message).toMatch(/^Free changes on January 1\. .*4 editing styles\. The other styles, /);
    expect(planNotice(early, FALLBACK_PLANS, new Date('2027-01-01T00:00:00Z'))).toBeNull();
  });
});
