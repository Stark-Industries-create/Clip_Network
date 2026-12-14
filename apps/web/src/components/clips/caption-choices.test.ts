import { describe, expect, it } from 'vitest';
import { previewCaption, trendNote } from './caption-choices';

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
});
