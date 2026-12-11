import { describe, expect, it } from 'vitest';
import { checkMilestones, crossedMilestone, nextMilestone, postedCount, streak, weekTally } from './momentum';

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
