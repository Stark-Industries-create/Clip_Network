import { describe, expect, it } from 'vitest';
import { type ClipJob } from '@/lib/saas-types';
import { findMoments, rankByScore, sortClips, stamp } from './clip-search';

const clip = (id: string, extra: Partial<ClipJob>) => ({ id, title: id, ...extra }) as ClipJob;

const clips = [
  clip('a', { title: 'Boss fight finale', transcript: 'He finally lands the combo', startSec: 300, highlight: { totalScore: 72, category: 'HYPE', reasons: { hook: 'Loud reaction' } } }),
  clip('b', { title: 'Quiet chat', transcript: 'Talking about the new patch notes', startSec: 20, highlight: { totalScore: 91, category: 'INFO' } }),
  clip('c', { title: 'Made by hand', startSec: 100 }),
];

describe('findMoments', () => {
  it('keeps every clip for an empty search', () => {
    expect(findMoments(clips, '   ')).toHaveLength(3);
  });

  it('needs every word, in any case, across title, transcript and reasons', () => {
    expect(findMoments(clips, 'BOSS combo').map((c) => c.id)).toEqual(['a']);
    expect(findMoments(clips, 'loud reaction').map((c) => c.id)).toEqual(['a']);
    expect(findMoments(clips, 'patch boss')).toEqual([]);
  });
});

describe('sortClips and rankByScore', () => {
  it('orders by score with unscored clips last, or by place in the recording', () => {
    expect(sortClips(clips, 'score').map((c) => c.id)).toEqual(['b', 'a', 'c']);
    expect(sortClips(clips, 'timeline').map((c) => c.id)).toEqual(['b', 'c', 'a']);
  });

  it('ranks only scored clips, strongest first', () => {
    const ranks = rankByScore(clips);
    expect(ranks.get('b')).toBe(1);
    expect(ranks.get('a')).toBe(2);
    expect(ranks.has('c')).toBe(false);
  });
});

describe('stamp', () => {
  it('pads minutes and seconds and adds hours when needed', () => {
    expect(stamp(286)).toBe('04:46');
    expect(stamp(3725)).toBe('1:02:05');
  });
});
