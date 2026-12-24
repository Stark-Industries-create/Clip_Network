import { describe, expect, it } from 'vitest';
import { CLIP_LINK_MESSAGE, UNSUPPORTED_LINK_MESSAGE, formatClock, pastedVideo, streamLinkProblem, youTubeVideoId } from './stream-links';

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

describe('pastedVideo', () => {
  it('opens one finished video at once, and nothing else', () => {
    expect(pastedVideo(' https://www.youtube.com/watch?v=dQw4w9WgXcQ\n')).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(pastedVideo('twitch.tv/videos/2345678901')).toBe('twitch.tv/videos/2345678901');
    for (const other of ['https://www.youtube.com/@creator', 'https://www.youtube.com/shorts/dQw4w9WgXcQ', 'https://www.twitch.tv/x/clip/Abc',
      'watch https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'hello', '']) expect(pastedVideo(other)).toBeNull();
  });
});

describe('youTubeVideoId', () => {
  it('reads the id of a single video', () => {
    for (const link of ['https://www.youtube.com/watch?v=arj7oStGLkU&t=12s', 'youtu.be/arj7oStGLkU?si=x', 'm.youtube.com/live/arj7oStGLkU']) {
      expect(youTubeVideoId(link), link).toBe('arj7oStGLkU');
    }
  });

  it('is null for channels, Shorts, other sites and ids that are not ids', () => {
    for (const link of ['youtube.com/@mkbhd', 'youtube.com/shorts/arj7oStGLkU', 'twitch.tv/videos/2345678901', 'youtube.com/watch?v=../../x', '']) {
      expect(youTubeVideoId(link), link).toBeNull();
    }
  });
});

describe('formatClock', () => {
  it('writes seconds as a video time', () => {
    expect([0, 65.9, 3725].map(formatClock)).toEqual(['0:00', '1:05', '1:02:05']);
  });
});
