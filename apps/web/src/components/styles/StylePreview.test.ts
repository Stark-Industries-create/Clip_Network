import { describe, expect, it } from 'vitest';
import { sampleStarWord } from './StylePreview';

describe('sampleStarWord', () => {
  it('picks the word the renderer lights in the sample line', () => {
    // The clip engine's starIndex picks index 4 ("everyone") for this same line.
    expect(sampleStarWord(['This', 'is', 'the', 'moment', 'everyone', 'waited', 'for'])).toBe(4);
  });
  it('stays inside a shorter sample and skips small words', () => {
    expect(sampleStarWord(['This', 'is', 'the', 'moment'])).toBe(3);
    expect(sampleStarWord(['This', 'is'])).toBe(-1);
  });
});
