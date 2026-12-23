import { describe, expect, it } from 'vitest';
import { computeJourney, siteJourney, sourceLabel } from './journey-funnel.js';

const t0 = new Date('2026-12-01T00:00:00Z');
const at = (hours: number) => new Date(t0.getTime() + hours * 3_600_000);

describe('computeJourney', () => {
  it('counts each waitlist and account step, and splits by first page', () => {
    const report = computeJourney({
      entries: [
        { email: 'A@x.com', source: '/guides/how-to-start-clipping-for-free#end', createdAt: t0, confirmedAt: at(1), approvedAt: at(2) },
        { email: 'b@x.com', source: '/', createdAt: t0, confirmedAt: null, approvedAt: null },
      ],
      registeredEmails: new Set(['a@x.com']),
      users: [
        { email: 'a@x.com', createdAt: at(0), source: '/guides/how-to-start-clipping-for-free', workspaceId: 'w1' },
        { email: 'c@x.com', createdAt: at(0), source: null, workspaceId: 'w2' },
        { email: 'd@x.com', createdAt: at(0), source: '/pricing/', workspaceId: null },
      ],
      plays: [{ workspaceId: 'w1', at: at(3) }, { workspaceId: 'w2', at: at(30) }],
      monitoring: [{ workspaceId: 'w1', at: at(100) }, { workspaceId: 'w2', at: at(200) }],
      limits: [{ workspaceId: 'w1' }],
      checkouts: [{ workspaceId: 'w1' }],
      paidWorkspaceIds: new Set(['w1']),
    });
    expect(report.waitlist.map((s) => s.count)).toEqual([2, 1, 1, 1]);
    // w2 played after 24 h and switched auto-clip on after 7 days: neither counts.
    expect(report.accounts.map((s) => s.count)).toEqual([3, 1, 1, 1, 1, 1]);
    const guide = report.bySource.find((r) => r.source === '/guides/how-to-start-clipping-for-free');
    expect(guide).toEqual({ source: '/guides/how-to-start-clipping-for-free', joined: 1, accounts: 1, activated: 1, paid: 1 });
    expect(report.bySource.find((r) => r.source === 'Unknown')?.accounts).toBe(1);
    expect(report.bySource.find((r) => r.source === '/pricing')?.accounts).toBe(1);
  });

  it('labels sources without query, hash or trailing slash', () => {
    expect(sourceLabel('/guides/x/?a=1')).toBe('/guides/x');
    expect(sourceLabel('/')).toBe('/');
    expect(sourceLabel(null)).toBe('Unknown');
  });
});

describe('siteJourney', () => {
  it('lists the public steps in order, with zero for a step nobody reached', () => {
    const report = siteJourney({ SITE_VISITED: 40, LINK_PASTED: 8, SIGNUP_OPENED: 5 }, t0, 3);
    expect(report?.steps.map((s) => s.count)).toEqual([40, 8, 0, 5, 3]);
    expect(report?.since).toBe(t0.toISOString());
  });

  it('is null when nothing was counted, instead of a funnel of zeros', () => {
    expect(siteJourney({}, null, 0)).toBeNull();
  });
});
