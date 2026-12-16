import { describe, expect, it } from 'vitest';
import { ALL_ACCOUNTS, previewCaption, sameChoice, startingScope, trendNote, type CaptionPost } from './caption-choices';

describe('caption choices', () => {
  it('says why a choice ranks where it does, in Google Trends words', () => {
    expect(trendNote({ query: 'ishowspeed robot', kind: 'RISING', value: 950 })).toBe('Rising +950% · ishowspeed robot');
    expect(trendNote({ query: 'ishowspeed robot', kind: 'RISING', value: 2350 })).toBe('Rising +2,350% · ishowspeed robot');
    expect(trendNote({ query: 'x', kind: 'BREAKOUT', value: 5000 })).toBe('Breakout · x');
    expect(trendNote({ query: 'ishowspeed gta', kind: 'TOP', value: 100 })).toBe('Top search · ishowspeed gta');
    expect(trendNote(null)).toBe('The clip’s own words, no trend');
  });

  it('previews the title, the creator tags, then the picked trend tags', () => {
    expect(previewCaption('Ni hao chat', ['#ishowspeed'], ['#ishowspeedrobot'])).toBe('Ni hao chat #ishowspeed #ishowspeedrobot');
    expect(previewCaption('Ni hao chat', [], [])).toBe('Ni hao chat');
  });

  it('opens on one account once titles differ, so a click cannot replace them all', () => {
    const post = (id: string, title: string | null): CaptionPost => ({
      id, title, hashtags: [], keptTags: [], captionText: title ?? '', platform: 'X', accountName: id, accountHandle: id, avatarUrl: null,
    });
    expect(startingScope([])).toBe(ALL_ACCOUNTS);
    expect(startingScope([post('a', 'One'), post('b', 'One')])).toBe(ALL_ACCOUNTS);
    expect(startingScope([post('a', 'One'), post('b', 'Two')])).toBe('a');
    expect(startingScope([post('a', 'One'), post('b', 'Two')], 'b')).toBe('b');
    expect(startingScope([post('a', 'One'), post('b', 'Two')], ALL_ACCOUNTS)).toBe(ALL_ACCOUNTS);
    expect(startingScope([post('a', 'One')], 'gone')).toBe(ALL_ACCOUNTS);
  });

  it('compares hashtags in any order', () => {
    expect(sameChoice({ title: 'A', hashtags: ['#x', '#y'] }, { title: 'A', hashtags: ['#y', '#x'] })).toBe(true);
    expect(sameChoice({ title: 'A', hashtags: [] }, { title: 'B', hashtags: [] })).toBe(false);
    expect(sameChoice({ title: 'A', hashtags: [] }, null)).toBe(false);
  });
});
