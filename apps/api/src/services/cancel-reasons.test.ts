import { describe, expect, it } from 'vitest';
import { groupCancelReasons } from './cancel-reasons.js';

const day = (n: number) => new Date(Date.UTC(2026, 11, n));
const row = (n: number, meta: unknown) => ({ createdAt: day(n), metadataJson: typeof meta === 'string' ? meta : JSON.stringify(meta) });

describe('groupCancelReasons', () => {
  it('counts each reason, most common first, and files unknown or missing reasons under NONE', () => {
    const report = groupCancelReasons([
      row(1, { reason: 'TOO_EXPENSIVE' }),
      row(2, { reason: 'TOO_EXPENSIVE', planTier: 'PRO' }),
      row(3, { reason: 'SWITCHING_TOOL' }),
      row(4, { reason: null }),
      row(5, { reason: 'SOMETHING_ELSE' }),
      row(6, 'not json'),
    ]);
    expect(report.reasons).toEqual([
      { reason: 'NONE', count: 3 },
      { reason: 'TOO_EXPENSIVE', count: 2 },
      { reason: 'SWITCHING_TOOL', count: 1 },
    ]);
  });

  it('keeps the most recent non-empty notes, newest first, up to the limit', () => {
    const rows = Array.from({ length: 14 }, (_, i) => row(i + 1, { reason: 'OTHER', note: i === 13 ? '   ' : `note ${i + 1}`, planTier: 'STARTER' }));
    const report = groupCancelReasons(rows);
    expect(report.notes).toHaveLength(10);
    expect(report.notes[0]).toEqual({ date: day(13).toISOString(), planTier: 'STARTER', reason: 'OTHER', note: 'note 13' });
    expect(report.notes[9]!.note).toBe('note 4');
  });

  it('returns empty lists when nothing was cancelled', () => {
    expect(groupCancelReasons([])).toEqual({ reasons: [], notes: [] });
  });
});
