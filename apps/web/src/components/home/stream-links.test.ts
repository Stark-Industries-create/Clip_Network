import { describe, expect, it } from 'vitest';
import { CLIP_LINK_MESSAGE, UNSUPPORTED_LINK_MESSAGE, streamLinkProblem } from './stream-links';

describe('stream link check', () => {
  it('accepts channels and full replays', () => {
    for (const link of [
      'twitch.tv/kaicenat', 'https://www.twitch.tv/videos/2345678901', 'twitch.tv/kaicenat/videos/2345678901',
      'kick.com/xqc', 'kick.com/xqc/videos/0b6f2c1e-8d1a-4c3e-9f00-1234567890ab',
      'youtube.com/@mkbhd', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'youtu.be/dQw4w9WgXcQ',
    ]) expect(streamLinkProblem(link), link).toBeNull();
  });

  it('turns down bare sites, pages that are not channels and replays without an id', () => {
    for (const link of ['twitch.tv', 'kick.com', 'youtube.com', 'youtube.com/watch', 'youtube.com/c/Name', 'kick.com/xqc/videos', 'vimeo.com/123', 'not a link']) {
      expect(streamLinkProblem(link), link).toBe(UNSUPPORTED_LINK_MESSAGE);
    }
  });

  it('explains that clips and Shorts are already short', () => {
    for (const link of ['clips.twitch.tv/FunnyClip', 'twitch.tv/kaicenat/clip/FunnyClip', 'kick.com/xqc/clips/abc', 'youtube.com/shorts/abc123']) {
      expect(streamLinkProblem(link), link).toBe(CLIP_LINK_MESSAGE);
    }
  });
});
