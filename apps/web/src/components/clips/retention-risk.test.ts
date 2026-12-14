import { describe, expect, it } from 'vitest';
import { momentReasons, readRetentionRisk, riskBand } from './retention-risk';

describe('readRetentionRisk', () => {
  it('reads the map and drops moments it cannot show', () => {
    const risk = readRetentionRisk({
      binSec: 1, bins: [10, 80, 55],
      moments: [
        { startSec: 1, endSec: 3, level: 'HIGH', reasons: ['STILL_PICTURE', 'SILENCE'] },
        { startSec: 2, endSec: 1, level: 'HIGH', reasons: [] },
        { startSec: 0, endSec: 1, level: 'HIGH', reasons: ['SOMETHING_NEW'] },
      ],
    });
    expect(risk?.bins).toEqual([10, 80, 55]);
    expect(risk?.moments).toHaveLength(1);
    expect(momentReasons(risk!.moments[0]!)).toBe('Picture unchanged, quiet');
  });

  it('shows nothing for a missing or malformed map', () => {
    expect(readRetentionRisk(null)).toBeNull();
    expect(readRetentionRisk({ binSec: 1, bins: [], moments: [] })).toBeNull();
    expect(readRetentionRisk({ binSec: 1, bins: [120], moments: [] })).toBeNull();
  });

  it('bands each second by risk', () => {
    expect([riskBand(10), riskBand(50), riskBand(70)]).toEqual(['LOW', 'MEDIUM', 'HIGH']);
  });
});
