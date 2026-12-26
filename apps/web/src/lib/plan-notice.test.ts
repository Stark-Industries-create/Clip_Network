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
  it('stays quiet for someone who made no clip this month, and on paid plans', () => {
    expect(planNotice(workspace({ clipsUsedThisPeriod: 0 }), FALLBACK_PLANS, now)).toBeNull();
    expect(planNotice(workspace({ planTier: 'STARTER', monthlyClipLimit: 100 }), FALLBACK_PLANS, now)).toBeNull();
    expect(planNotice(null, FALLBACK_PLANS, now)).toBeNull();
  });

  it('offers the next plan once the clips are used, with the day they come back', () => {
    const notice = planNotice(workspace({ clipsUsedThisPeriod: 10, planChangesAt: '2027-01-01T00:00:00Z' }), FALLBACK_PLANS, now);
    expect(notice?.message).toContain('January 1');
    expect(notice?.href).toBe('/settings/billing?checkout=starter');
    expect(planNotice(workspace({ planTier: 'STARTER', monthlyClipLimit: 100, clipsUsedThisPeriod: 100 }), FALLBACK_PLANS, now)?.actionLabel).toBe('Get Pro');
    expect(planNotice(workspace({ planTier: 'ENTERPRISE', monthlyClipLimit: 1500, clipsUsedThisPeriod: 1500 }), FALLBACK_PLANS, now)).toBeNull();
  });

  it('tells early Free workspaces what changes until the day it does', () => {
    const early = workspace({ planChangesAt: '2027-01-01T00:00:00Z' });
    expect(planNotice(early, FALLBACK_PLANS, now)?.message).toBe('Free changes on January 1, to 2 hours of video a month.');
    expect(planNotice(early, FALLBACK_PLANS, now)?.detail).toMatch(/^From January 1 you keep .*4 editing styles\. 3 new clips a month are in full HD, and the others get a small watermark\. The other styles, Autopilot and scheduled posts move to Starter\. Automatic clipping already has/);
    expect(planNotice(early, FALLBACK_PLANS, new Date('2027-01-01T00:00:00Z'))?.reminder).toBe(true);
  });

  it('reminds someone on Free of one thing Starter adds, a new line each week', () => {
    const free = workspace({ hdClips: { limit: 3, left: 2 } });
    const weeks = [0, 7, 14, 21].map((days) => planNotice(free, FALLBACK_PLANS, new Date(now.getTime() + days * 86_400_000))!);
    expect(new Set(weeks.map((n) => n.id)).size).toBe(4);
    expect(new Set(weeks.map((n) => n.message)).size).toBe(4);
    expect(weeks.every((n) => n.reminder && n.actionLabel === 'Get Starter' && n.message.length <= 80)).toBe(true);
    expect(weeks.some((n) => n.message.startsWith('2 of 3 HD clips left this month.'))).toBe(true);
    // The same week keeps its id, so a closed reminder stays closed.
    expect(planNotice(free, FALLBACK_PLANS, new Date(now.getTime() + 3_600_000))?.id).toBe(weeks[0]!.id);
  });
});
