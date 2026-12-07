import { describe, expect, it } from 'vitest';
import { parsePendingLink, withPendingLink } from './pending-link';

describe('pending link', () => {
  it('keeps channel and replay links people paste on the home page', () => {
    for (const link of [
      'twitch.tv/somestreamer',
      'https://www.youtube.com/@channel',
      'https://www.twitch.tv/videos/2345678901',
      'kick.com/name/videos/0b1c2d3e-aaaa-bbbb-cccc-123456789abc',
      'https://youtu.be/dQw4w9WgXcQ?t=42',
    ]) expect(parsePendingLink(link), link).toBe(link);
    expect(parsePendingLink('  twitch.tv/name  ')).toBe('twitch.tv/name');
  });

  it('refuses text that is not one link', () => {
    for (const raw of [null, '', 'hello world', 'javascript:alert(1)', 'not a link', `twitch.tv/${'a'.repeat(300)}`]) {
      expect(parsePendingLink(raw), String(raw)).toBeNull();
    }
  });

  it('puts the link on the sign-up path, and leaves the path alone when it is not a link', () => {
    expect(withPendingLink('/register', 'https://www.twitch.tv/videos/123456'))
      .toBe('/register?link=https%3A%2F%2Fwww.twitch.tv%2Fvideos%2F123456');
    expect(withPendingLink('/register?plan=pro', 'kick.com/name')).toBe('/register?plan=pro&link=kick.com%2Fname');
    expect(withPendingLink('/dashboard', 'two words')).toBe('/dashboard');
  });
});
