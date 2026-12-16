import { describe, expect, it } from 'vitest';
import { parseHashtags } from './hashtags';

describe('parseHashtags', () => {
  it('reads hashtags with or without #, split by spaces or commas, once each', () => {
    expect(parseHashtags(' #shorts, gaming  ##daily #Shorts ')).toEqual(['#shorts', '#gaming', '#daily']);
    expect(parseHashtags(' , # ')).toEqual([]);
  });
});
