import { describe, expect, it } from 'vitest';
import { linkEmbed } from './channel-link';

describe('linkEmbed', () => {
  it('finds the video in every kind of YouTube and Twitch link', () => {
    const video = { kind: 'YOUTUBE', id: 'EOikDa1Yuho' };
    expect(linkEmbed('https://www.youtube.com/watch?v=EOikDa1Yuho&t=30s')).toEqual(video);
    expect(linkEmbed('youtu.be/EOikDa1Yuho?si=abc')).toEqual(video);
    expect(linkEmbed('https://m.youtube.com/live/EOikDa1Yuho')).toEqual(video);
    expect(linkEmbed('https://www.twitch.tv/videos/2345678901')).toEqual({ kind: 'TWITCH', id: '2345678901' });
  });
  it('has no player for channels, Kick, clips and other text', () => {
    for (const link of ['https://www.youtube.com/@rajshamani', 'https://kick.com/name/videos/1', 'https://www.twitch.tv/name/clip/Some', 'https://www.youtube.com/watch', '']) {
      expect(linkEmbed(link)).toBeNull();
    }
  });
});
