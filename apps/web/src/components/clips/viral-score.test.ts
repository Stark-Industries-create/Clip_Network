import { describe, expect, it } from 'vitest';
import { readViralScore, viralSummary, type ViralScore } from './viral-score';

const score: ViralScore = {
  total: 74, tier: 'PROMISING', coverage: 72, confidence: 'MEDIUM',
  factors: [{ id: 'SOUND', weight: 5, score: null, source: 'MISSING', evidence: 'Not measured yet.' }],
  weaknesses: [{ factor: 'VISUAL', atSec: 9.1, detail: 'The picture stays the same for 17.6 s.' }],
};

describe('viral score on the clip page', () => {
  it('says what the score rests on', () => {
    expect(viralSummary(score)).toBe('72% measured · medium confidence');
  });

  it('accepts the API shape and refuses anything else', () => {
    expect(readViralScore(score)).toBe(score);
    expect(readViralScore(null)).toBeNull();
    expect(readViralScore({ total: 80 })).toBeNull();
  });
});
