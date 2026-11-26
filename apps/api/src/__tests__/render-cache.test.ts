import { describe, expect, it } from 'vitest';
import { pickCachedSection, sectionCacheFolder, sectionCacheKey } from '../engines/editing/render-clip.js';
import { splitEvenly } from '../engines/editing/speech-timing.js';

describe('render caches', () => {
  const url = 'https://www.twitch.tv/videos/2940760392';

  it('keeps every section of one recording in one folder, named by its range in milliseconds', () => {
    const folder = sectionCacheFolder(url);
    expect(folder).toMatch(/^shared\/sections\/[0-9a-f]{32}\/$/);
    expect(sectionCacheFolder('https://www.twitch.tv/videos/1')).not.toBe(folder);
    expect(sectionCacheKey(url, 514, 546.525)).toBe(`${folder}514000-546525.mp4`);
  });

  it('picks the shortest cached section that holds the whole range', () => {
    const folder = sectionCacheFolder(url);
    const keys = [`${folder}500000-600000.mp4`, `${folder}510000-560000.mp4`, `${folder}515000-560000.mp4`, `${folder}notes.txt`];
    expect(pickCachedSection(keys, 514, 547)).toEqual({ key: `${folder}510000-560000.mp4`, fromSec: 510, toSec: 560 });
    // Ends after every cached section: nothing fits.
    expect(pickCachedSection(keys, 514, 601)).toBeNull();
    // Starts more than a minute into a cached section: downloading the part is cheaper.
    expect(pickCachedSection([`${folder}0-600000.mp4`], 514, 547)).toBeNull();
  });

  it('splits speech pieces into even groups for parallel whisper processes', () => {
    expect(splitEvenly([1, 2, 3, 4, 5, 6, 7, 8, 9], 4)).toEqual([[1, 2, 3], [4, 5], [6, 7], [8, 9]]);
    expect(splitEvenly([1, 2], 4)).toEqual([[1], [2]]);
    expect(splitEvenly([], 4)).toEqual([]);
  });
});
