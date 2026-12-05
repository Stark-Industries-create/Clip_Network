import { describe, expect, it } from 'vitest';
import { sharpThumbnail, thumbnailFallback } from './thumbnails';

describe('sharp thumbnails', () => {
  it('asks platforms for their 1280x720 thumbnail', () => {
    expect(sharpThumbnail('https://i.ytimg.com/vi/224QFgY9PTM/mqdefault.jpg')).toBe('https://i.ytimg.com/vi/224QFgY9PTM/hq720.jpg');
    expect(sharpThumbnail('https://i.ytimg.com/vi_webp/224QFgY9PTM/hqdefault.webp')).toBe('https://i.ytimg.com/vi_webp/224QFgY9PTM/hq720.webp');
    expect(sharpThumbnail('https://static-cdn.jtvnw.net/cf_vods/abc/thumb/thumb0-640x360.jpg')).toBe('https://static-cdn.jtvnw.net/cf_vods/abc/thumb/thumb0-1280x720.jpg');
    expect(sharpThumbnail('https://i.ytimg.com/vi/224QFgY9PTM/maxresdefault.jpg')).toBe('https://i.ytimg.com/vi/224QFgY9PTM/maxresdefault.jpg');
    expect(sharpThumbnail('http://minio.localhost:9000/clip.jpg?sig=1')).toBe('http://minio.localhost:9000/clip.jpg?sig=1');
  });

  it('steps down to a size that always exists', () => {
    expect(thumbnailFallback('https://i.ytimg.com/vi/224QFgY9PTM/hq720.jpg', 'https://i.ytimg.com/vi/224QFgY9PTM/mqdefault.jpg'))
      .toBe('https://i.ytimg.com/vi/224QFgY9PTM/hqdefault.jpg');
    const twitch = 'https://static-cdn.jtvnw.net/cf_vods/abc/thumb/thumb0-640x360.jpg';
    expect(thumbnailFallback(sharpThumbnail(twitch), twitch)).toBe(twitch);
    expect(thumbnailFallback('https://example.com/a.jpg', 'https://example.com/a.jpg')).toBeNull();
  });
});
