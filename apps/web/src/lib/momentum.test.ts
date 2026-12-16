import { describe, expect, it } from 'vitest';
import { approvedCount, checkMilestones, crossedMilestone, milestoneCounts, momentumClipsFromSummary, nextMilestone, postedCount, streak, weekTally, type MomentumClip } from './momentum';

const now = new Date(2026, 11, 11, 15, 0);
const at = (daysAgo: number, hour = 12) => new Date(2026, 11, 11 - daysAgo, hour).toISOString();

function memoryStorage() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
}

describe('weekTally', () => {
  it('counts approvals and live posts per local day, oldest first, ending today', () => {
    const days = weekTally([
      { approvalStatus: 'APPROVED', approvedAt: at(0), publishPosts: [{ status: 'PUBLISHED_LIVE', publishedAt: at(0) }, { status: 'FAILED', publishedAt: at(0) }] },
      { approvalStatus: 'APPROVED', approvedAt: at(2) },
      { approvalStatus: 'REJECTED', approvedAt: at(1) },
      { approvalStatus: 'APPROVED', approvedAt: at(9) },
    ], now);
    expect(days).toHaveLength(7);
    expect(days[6]).toMatchObject({ today: true, approved: 1, posted: 1 });
    expect(days[4]).toMatchObject({ approved: 1, posted: 0 });
    expect(days[5]).toMatchObject({ approved: 0, posted: 0 });
  });
});

describe('streak', () => {
  it('counts days in a row, still alive when the last active day was yesterday', () => {
    const clips = [1, 2, 3].map((d) => ({ approvalStatus: 'APPROVED', approvedAt: at(d) }));
    expect(streak(clips, now)).toBe(3);
    expect(streak([...clips, { approvalStatus: 'APPROVED', approvedAt: at(0) }], now)).toBe(4);
  });
  it('breaks after a whole empty day', () => {
    expect(streak([{ approvalStatus: 'APPROVED', approvedAt: at(2) }], now)).toBe(0);
  });
});

describe('milestones', () => {
  it('finds the next round number and the highest one crossed', () => {
    expect(nextMilestone(0)).toEqual({ from: 0, to: 1 });
    expect(nextMilestone(18)).toEqual({ from: 10, to: 25 });
    expect(crossedMilestone(3, 12)).toBe(10);
    expect(crossedMilestone(10, 12)).toBeNull();
  });

  it('records silently the first time, then fires once per milestone and never twice', () => {
    const storage = memoryStorage();
    expect(checkMilestones('w1', { approved: 40, posted: 3 }, storage)).toEqual([]);
    expect(checkMilestones('w1', { approved: 51, posted: 3 }, storage)).toEqual([{ kind: 'approved', count: 50 }]);
    // A clip un-approved and approved again does not repeat the milestone.
    expect(checkMilestones('w1', { approved: 49, posted: 3 }, storage)).toEqual([]);
    expect(checkMilestones('w1', { approved: 51, posted: 5 }, storage)).toEqual([{ kind: 'posted', count: 5 }]);
  });

  it('counts only posts that reached the platform', () => {
    expect(postedCount([{ publishPosts: [{ status: 'PUBLISHED_LIVE' }, { status: 'SCHEDULED' }, { status: 'SUBMITTED' }] }])).toBe(2);
  });
});

/**
 * GET /api/v1/clips/summary in miniature: the same rules the server applies (APPROVED clips by approvedAt, posts
 * that reached a platform by publishedAt, last 90 days, oldest first), so the test shows the summary gives Home
 * the same week, run and milestone counts as the full clip list did.
 */
function summaryOf(clips: MomentumClip[], when: Date) {
  const since = when.getTime() - 90 * 86_400_000;
  const recent = (iso: string | null | undefined): iso is string => !!iso && new Date(iso).getTime() >= since;
  const byTime = (a: string, b: string) => new Date(a).getTime() - new Date(b).getTime();
  const POSTED = ['PUBLISHED_LIVE', 'PUBLISHED_SANDBOX', 'SUBMITTED', 'PUBLISHED'];
  const posts = clips.flatMap((c) => (c.publishPosts ?? []).filter((p) => POSTED.includes(p.status)));
  return {
    approved: clips.filter((c) => c.approvalStatus === 'APPROVED').length,
    posted: posts.length,
    approvedAt: clips.filter((c) => c.approvalStatus === 'APPROVED').map((c) => c.approvedAt).filter(recent).sort(byTime),
    publishedAt: posts.map((p) => p.publishedAt).filter(recent).sort(byTime),
  };
}

describe('summary input', () => {
  // Late-evening and early-morning times check that the stand-ins keep local-day bucketing.
  const fixture: MomentumClip[] = [
    { approvalStatus: 'APPROVED', approvedAt: at(0, 23), publishPosts: [{ status: 'PUBLISHED_LIVE', publishedAt: at(0, 1) }, { status: 'FAILED', publishedAt: at(0) }] },
    { approvalStatus: 'APPROVED', approvedAt: at(1, 0), publishPosts: [{ status: 'SUBMITTED', publishedAt: at(1, 23) }, { status: 'PUBLISHED_SANDBOX', publishedAt: at(1) }] },
    { approvalStatus: 'APPROVED', approvedAt: at(2), publishPosts: [{ status: 'PUBLISHED', publishedAt: null }] },
    { approvalStatus: 'APPROVED', approvedAt: at(3, 6) },
    { approvalStatus: 'REJECTED', approvedAt: at(4) },
    { approvalStatus: 'AWAITING_APPROVAL', publishPosts: [{ status: 'QUEUED', publishedAt: null }] },
    { approvalStatus: 'APPROVED', approvedAt: at(6, 22), publishPosts: [{ status: 'PUBLISHED_LIVE', publishedAt: at(7) }] },
    { approvalStatus: 'APPROVED', approvedAt: at(40) },
    { approvalStatus: 'APPROVED', approvedAt: null },
    // Older than 90 days: still counted for milestones, left out of the times.
    { approvalStatus: 'APPROVED', approvedAt: at(200), publishPosts: [{ status: 'PUBLISHED_LIVE', publishedAt: at(150) }] },
  ];
  const summary = summaryOf(fixture, now);
  const standIns = momentumClipsFromSummary(summary);

  it('gives the same week as the full list', () => {
    const strip = (days: ReturnType<typeof weekTally>) => days.map(({ key, approved, posted, today }) => ({ key, approved, posted, today }));
    expect(strip(weekTally(standIns, now))).toEqual(strip(weekTally(fixture, now)));
    expect(weekTally(standIns, now)[6]).toMatchObject({ approved: 1, posted: 1 });
  });

  it('gives the same run of days as the full list', () => {
    expect(streak(standIns, now)).toBe(streak(fixture, now));
    expect(streak(standIns, now)).toBe(4);
  });

  it('gives the same milestone counts as the full list', () => {
    expect(milestoneCounts(summary)).toEqual(milestoneCounts(fixture));
    expect(milestoneCounts(fixture)).toEqual({ approved: approvedCount(fixture), posted: postedCount(fixture) });
    expect(milestoneCounts(summary)).toEqual({ approved: 8, posted: 6 });
  });
});
