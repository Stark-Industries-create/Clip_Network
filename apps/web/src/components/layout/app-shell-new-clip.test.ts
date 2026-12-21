import { describe, expect, it } from 'vitest';
import { showsNewClip } from './new-clip';

const maker = ['clip.review', 'clip.edit'];

describe('the header New clip button', () => {
  it('shows on every app page for people who can make clips', () => {
    for (const path of ['/clips', '/approvals', '/calendar', '/analytics', '/creators/abc', '/settings/styles', '/clips/abc']) {
      expect(showsNewClip(path, maker)).toBe(true);
    }
  });

  it('hides where a clip is already being started', () => {
    for (const path of ['/dashboard', '/clips/new', '/clips/new/manual', '/clips/new/video/1', '/replays/new', '/onboarding']) {
      expect(showsNewClip(path, maker)).toBe(false);
    }
  });

  it('hides for viewers who cannot make clips', () => {
    expect(showsNewClip('/clips', ['clip.review'])).toBe(false);
    expect(showsNewClip('/clips', [])).toBe(false);
  });

  it('does not treat a path that only starts with the same letters as a start page', () => {
    expect(showsNewClip('/clips/newest', maker)).toBe(true);
  });
});
