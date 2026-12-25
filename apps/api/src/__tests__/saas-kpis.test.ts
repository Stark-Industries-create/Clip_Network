import { describe, expect, it } from 'vitest';
import {
  activation, activeCount, activeDays, backlog, engagementKpis, failureReason, firstClipMinutes, keptByPeople, paymentRecovery, pct, quietCustomers, retentionGrid, revenueKpis, revenueMovement, startWaitMinutes, topFailures, upgradeReady,
} from '../services/saas-kpis.js';

const NOW = new Date('2026-12-23T12:00:00Z'); // a Wednesday
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (days: number, hours = 0) => new Date(NOW.getTime() - days * DAY - hours * HOUR);
const ws = (id: string, planTier: string, billingSubscriptionId: string | null = null, subscriptionStatus = 'ACTIVE') =>
  ({ id, planTier, subscriptionStatus, billingSubscriptionId });

describe('Admin key figures', () => {
  it('gives no rate when there is nothing to divide by', () => {
    expect(pct(0, 0)).toBeNull();
    expect(pct(1, 3)).toBe(33.3);
    expect(keptByPeople([])).toEqual({ decided: 0, kept: 0, pct: null });
  });

  it('counts only subscriptions as revenue; a plan an admin gave is reported apart', () => {
    const data = revenueKpis({
      workspaces: [ws('a', 'PRO', 'sub_a'), ws('b', 'STARTER', 'sub_b'), ws('gift', 'PRO'), ws('free', 'FREE')],
      startedIds: [], cancelledIds: [], payments: { paid: 9, failed: 1 },
    });
    expect(data).toMatchObject({ customers: 2, grantedPlans: 1, paidSharePct: 50, paymentSuccessPct: 90, churnPct: 0 });
    expect(data.arrUsd).toBe(data.billedMrrUsd * 12);
    expect(data.arpaUsd).toBe(data.billedMrrUsd / 2);
  });

  it('measures churn against the customers there were when the period began', () => {
    const data = revenueKpis({
      // a and b were customers before; c joined; d was a customer and left; e joined and left inside the period.
      workspaces: [ws('a', 'PRO', 'sub_a'), ws('b', 'PRO', 'sub_b', 'PAST_DUE'), ws('c', 'PRO', 'sub_c'), ws('d', 'FREE', null, 'CANCELLED'), ws('e', 'FREE', null, 'CANCELLED')],
      startedIds: ['c', 'e', 'e'], cancelledIds: ['d', 'e'], payments: { paid: 0, failed: 0 },
    });
    expect(data).toMatchObject({ started: 2, cancelled: 2, customersAtStart: 3, lost: 1, joined: 1, customersNow: 3, churnPct: 33.3, paymentSuccessPct: null });
    expect(revenueKpis({ workspaces: [ws('free', 'FREE')], startedIds: [], cancelledIds: [], payments: { paid: 0, failed: 0 } }))
      .toMatchObject({ churnPct: null, arpaUsd: null, billedMrrUsd: 0 });
  });

  it('counts active workspaces once each, and stickiness from an average day', () => {
    const activity = [
      ...Array.from({ length: 30 }, (_, day) => ({ workspaceId: 'daily', at: ago(day, 1) })),
      { workspaceId: 'once', at: ago(10) }, { workspaceId: 'once', at: ago(10, 1) }, { workspaceId: 'old', at: ago(40) },
    ];
    expect(activeCount(activity, ago(7), NOW)).toBe(1);
    const data = engagementKpis([], activity, ago(7), NOW);
    expect(data).toMatchObject({ active24h: 1, active7d: 1, active7dBefore: 2, active30d: 2 });
    // "once" is active on two rolling days (either side of ten days ago): (30 + 2) / 30 of 2 workspaces.
    expect(data.stickinessPct).toBe(53.3);
    expect(data.series).toHaveLength(8);
  });

  it('activation leaves out workspaces younger than a day and plays after the first day', () => {
    const workspaces = [{ id: 'yes', createdAt: ago(5) }, { id: 'late', createdAt: ago(5) }, { id: 'new', createdAt: ago(0, 3) }];
    const plays = [{ workspaceId: 'yes', at: ago(4, 20) }, { workspaceId: 'late', at: ago(3) }, { workspaceId: 'new', at: ago(0, 1) }];
    expect(activation(workspaces, plays, ago(7), NOW, NOW)).toEqual({ eligible: 2, activated: 1, pct: 50 });
  });

  it('retention grid: weeks count from each sign-up, and a week not lived through yet is blank', () => {
    // Both signed up in the week of Monday 7 December; the younger one 12 days ago has finished only week 0.
    const workspaces = [{ id: 'a', createdAt: ago(16) }, { id: 'b', createdAt: ago(12) }];
    const grid = retentionGrid(workspaces, [
      { workspaceId: 'a', at: ago(15) }, { workspaceId: 'a', at: ago(8) }, { workspaceId: 'b', at: ago(11) }, { workspaceId: 'b', at: ago(20) },
    ], NOW, 4);
    expect(grid).toEqual([{ week: '2026-12-07', workspaces: 2, activePct: [100, null, null] }]);
    expect(retentionGrid([{ id: 'ancient', createdAt: ago(100) }], [], NOW, 4)).toEqual([]);
  });

  it('groups failures by plain reason, without attempt numbers or program output', () => {
    expect(failureReason('Attempt 2 failed: Could not download this section of the recording. Check that it is still available. (yt-dlp: x)'))
      .toBe('Could not download this section of the recording');
    expect(failureReason('whisper-cli failed (stopped: took too long)')).toBe('whisper-cli failed');
    expect(failureReason(null)).toBe('No reason recorded');
    expect(topFailures([
      { kind: 'CLIP', message: 'Too slow. A' }, { kind: 'CLIP', message: 'Too slow. B' }, { kind: 'POST', message: 'Too slow.' },
    ])).toEqual([{ kind: 'CLIP', reason: 'Too slow', count: 2 }, { kind: 'POST', reason: 'Too slow', count: 1 }]);
  });

  it('says whether the queue is being worked off, and only then how long it takes', () => {
    expect(backlog(0, 5, 1)).toEqual({ trend: 'CLEAR', days: null });
    expect(backlog(150, 20, 50)).toEqual({ trend: 'SHRINKING', days: 5 });
    expect(backlog(150, 50, 20)).toEqual({ trend: 'GROWING', days: null });
    expect(backlog(150, 0, 0)).toEqual({ trend: 'STEADY', days: null });
  });

  it('times the first clip from the request, or from when the recording was found', () => {
    const ready = ago(1);
    expect(firstClipMinutes([
      { detectedAt: ago(3), requestedAt: ago(1, 1), firstClipReadyAt: ready },
      { detectedAt: ago(1, 3), requestedAt: ago(0), firstClipReadyAt: ready },
      { detectedAt: ago(3), requestedAt: null, firstClipReadyAt: null },
    ])).toEqual({ median: 120, p90: 168, samples: 2, withinHourPct: 50 });
  });

  it('times how long a recording waited to start, from when it could first be checked', () => {
    const HALF = HOUR / 2;
    const row = (over: object) => ({ detectedAt: ago(1), readyAt: null, requestedAt: null, analysisFinishedAt: ago(0), analysisMs: HALF, ...over });
    expect(startWaitMinutes([
      // Seen live a day ago, ended an hour ago, started half an hour ago.
      row({ readyAt: ago(0, 1) }),
      // Found 40 minutes ago; asked for again after it was checked.
      row({ detectedAt: new Date(NOW.getTime() - 40 * 60_000), requestedAt: NOW }),
      // Held by the plan after someone asked, then released.
      row({ requestedAt: ago(0, 9), readyAt: ago(0, 1) }),
      row({ analysisFinishedAt: null }), row({ analysisMs: null }),
    ])).toEqual({ median: 30, p90: 30, samples: 3, onTimePct: 33.3 });
    expect(startWaitMinutes([])).toEqual({ median: null, p90: null, samples: 0, onTimePct: null });
  });

  it('counts a clip once, by the last decision on it', () => {
    expect(keptByPeople([
      { clipId: 'a', action: 'REJECT' }, { clipId: 'a', action: 'EDIT' }, { clipId: 'a', action: 'APPROVE' }, { clipId: 'b', action: 'REJECT' },
    ])).toEqual({ decided: 2, kept: 1, pct: 50 });
  });

  it('compares plan value gained with plan value lost, once per workspace', () => {
    const on = (workspaceId: string, planTier: string) => ({ workspaceId, metadataJson: JSON.stringify({ planTier }) });
    const data = revenueMovement([on('a', 'PRO'), on('a', 'PRO'), on('b', 'STARTER'), { workspaceId: 'c', metadataJson: '{' }], [{ workspaceId: 'd', planTier: 'STARTER' }]);
    expect(data.gainedUsd).toBeGreaterThan(data.lostUsd);
    expect(data.gainedPerDollarLost).toBe(Math.round((data.gainedUsd / data.lostUsd) * 10) / 10);
    expect(revenueMovement([on('a', 'PRO')], []).gainedPerDollarLost).toBeNull();
  });

  it('counts a failed payment as recovered only when a payment came after it', () => {
    expect(paymentRecovery([
      { workspaceId: 'a', status: 'FAILED', createdAt: ago(5) }, { workspaceId: 'a', status: 'PAID', createdAt: ago(3) },
      { workspaceId: 'b', status: 'PAID', createdAt: ago(6) }, { workspaceId: 'b', status: 'FAILED', createdAt: ago(2) },
    ])).toEqual({ failed: 2, recovered: 1, pct: 50 });
    expect(paymentRecovery([]).pct).toBeNull();
  });

  it('groups workspaces by the days they were active, and ignores older activity', () => {
    const days = (workspaceId: string, n: number) => Array.from({ length: n }, (_, i) => ({ workspaceId, at: ago(i, 1) }));
    expect(activeDays([...days('most', 20), ...days('weekly', 5), ...days('few', 2), ...days('once', 1), { workspaceId: 'old', at: ago(40) }], NOW))
      .toEqual([{ key: 'MOST', workspaces: 1 }, { key: 'WEEKLY', workspaces: 1 }, { key: 'FEW', workspaces: 1 }, { key: 'ONCE', workspaces: 1 }]);
  });

  it('finds free workspaces near their limit that are still active, and paying ones that went quiet', () => {
    const row = (id: string, planTier: string, used: number, sub: string | null = null, created = 60) => ({
      ...ws(id, planTier, sub), name: id, createdAt: ago(created), clipsUsedThisPeriod: used, monthlyClipLimit: 10,
    });
    const rows = [row('ready', 'FREE', 9), row('gone', 'FREE', 10), row('light', 'FREE', 2), row('quiet', 'PRO', 1, 'sub_q'), row('busy', 'PRO', 1, 'sub_b'), row('new', 'PRO', 0, 'sub_n', 3), row('gift', 'PRO', 0)];
    const last = new Map([['ready', ago(1)], ['gone', ago(30)], ['light', ago(1)], ['quiet', ago(20)], ['busy', ago(1)]]);
    expect(upgradeReady(rows, last, NOW).map((r) => r.id)).toEqual(['ready']);
    expect(quietCustomers(rows, last, NOW).map((r) => r.id)).toEqual(['quiet']);
  });
});
