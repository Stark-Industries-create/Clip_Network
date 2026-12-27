import { describe, expect, it } from 'vitest';
import { onePerPlatform, repeatMessage, type RepeatPost } from './repeat-posts';

const yt = (id: string) => ({ id, platform: 'YOUTUBE_SHORTS' });
const tiktok = { id: 't', platform: 'TIKTOK' };
const on = (socialAccountId: string, live = true): RepeatPost => ({ socialAccountId, platform: 'YOUTUBE_SHORTS', handle: `@${socialAccountId}`, live });

describe('repeat posts', () => {
  it('says nothing for one account per platform', () => {
    expect(repeatMessage([yt('a'), tiktok], [[]])).toBeNull();
    // Its own post on the same account is no repeat, and another platform is none either.
    expect(repeatMessage([yt('a')], [[on('a')]])).toBeNull();
    expect(repeatMessage([tiktok], [[on('a')]])).toBeNull();
  });
  it('warns about several channels and offers one per platform', () => {
    const found = repeatMessage([yt('a'), yt('b'), tiktok], [[]]);
    expect(found?.text).toBe('The same clip would go to 2 YouTube accounts. YouTube can count repeats across channels as spam.');
    expect(found?.canKeepOne).toBe(true);
    expect(onePerPlatform([yt('a'), yt('b'), tiktok]).map((a) => a.id)).toEqual(['a', 't']);
  });
  it('names the channel that already has the clip', () => {
    const found = repeatMessage([yt('a')], [[on('b')]]);
    expect(found?.text).toContain('This clip is already on @b.');
    expect(found?.canKeepOne).toBe(false);
    expect(repeatMessage([yt('a')], [[on('b', false)]])?.text).toContain('already set for @b');
  });
  it('counts clips when many are posted', () => {
    expect(repeatMessage([yt('a')], [[on('b')], [], []])?.text).toContain('1 of these 3 clips already goes to another account.');
  });
});
