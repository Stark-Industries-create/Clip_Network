import { describe, expect, it } from 'vitest';
import type { Prisma } from '@prisma/client';
import { editQualitySnapshot } from '../engines/editing/edit-quality.js';

const tx = (scoresJson: string | null) => ({
  highlight: { findUnique: async () => (scoresJson ? { scoresJson } : null) },
}) as unknown as Prisma.TransactionClient;

describe('editQualitySnapshot', () => {
  it('records the predicted score, factors, flagged checks and swipe risk of a render', async () => {
    const snapshot = await editQualitySnapshot(tx(JSON.stringify({ hook: 80, story: 70, context: 90, emotion: 60, reaction: 85, shareability: 75 })),
      { id: 'clip', transcript: 'one two three four five' }, {
        durationSec: 30,
        editReview: [
          { id: 'HOOK', ok: true, detail: '', value: 0.1, atSec: 0 },
          { id: 'VISUAL_CHANGE', ok: false, detail: '', value: 12, atSec: 4 },
          { id: 'ENDING', ok: true, detail: '', value: 1, atSec: 29 },
        ],
        retentionRisk: { binSec: 1, bins: [10, 75, 55, 0], moments: [
          { startSec: 1, endSec: 2, level: 'HIGH', reasons: ['STILL_PICTURE'] },
          { startSec: 2, endSec: 3, level: 'MEDIUM', reasons: ['SILENCE'] },
        ] },
      });
    expect(snapshot).toMatchObject({ v: 1, failed: ['VISUAL_CHANGE'], risk: { high: 1, medium: 1, max: 75 } });
    expect(snapshot.viral).toEqual(expect.any(Number));
    expect(snapshot.factors.REPLAY).toEqual(expect.any(Number));
    expect(snapshot.factors.RETENTION).toBeNull();
  });

  it('keeps a render without checks or moment analysis as a missing score, not a guess', async () => {
    const snapshot = await editQualitySnapshot(tx(null), { id: 'clip', transcript: '' }, { durationSec: 20 });
    expect(snapshot).toMatchObject({ viral: null, failed: [], risk: null });
    expect(snapshot.coverage).toBeLessThan(50);
  });
});
