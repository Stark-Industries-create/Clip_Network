import { describe, expect, it } from 'vitest';
import { DESTINATIONS, matchDestinations } from './quick-jump-destinations';

describe('matchDestinations', () => {
  it('returns everything for an empty query', () => {
    expect(matchDestinations('  ')).toHaveLength(DESTINATIONS.length);
  });
  it('finds a page by another word for it', () => {
    expect(matchDestinations('upgrade').map((d) => d.href)).toEqual(['/settings/billing']);
  });
  it('needs every word to match and ignores case', () => {
    expect(matchDestinations('CLIP video')[0]?.label).toBe('Clip a video');
  });
  it('puts labels that start with the text first', () => {
    expect(matchDestinations('clips')[0]?.label).toBe('Clips');
  });
  it('returns nothing when no word matches', () => {
    expect(matchDestinations('zzz')).toEqual([]);
  });
});
