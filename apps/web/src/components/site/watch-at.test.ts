import { describe, expect, it } from 'vitest';
import { watchAt } from './watch-at';

describe('watchAt', () => {
  it('adds the start time to a watch link that already has a query', () => {
    expect(watchAt('https://www.youtube.com/watch?v=abc123', 75.9)).toBe('https://www.youtube.com/watch?v=abc123&t=75s');
  });

  it('works for short youtu.be links with no query', () => {
    expect(watchAt('https://youtu.be/abc123', 12)).toBe('https://youtu.be/abc123?t=12s');
  });

  it('replaces a start time the link already had', () => {
    expect(watchAt('https://www.youtube.com/watch?v=abc123&t=5s', 40)).toBe('https://www.youtube.com/watch?v=abc123&t=40s');
  });

  it('never goes below zero', () => {
    expect(watchAt('https://youtu.be/abc123', -3)).toBe('https://youtu.be/abc123?t=0s');
  });
});
