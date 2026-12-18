import { describe, expect, it } from 'vitest';
import { postCaption } from '../engines/trends/index.js';
import { youtubeCaption, youtubeHashtags, youtubeTitle, TITLE_HASHTAGS, DESCRIPTION_HASHTAGS } from '../engines/trends/youtube-caption.js';
import { youtubeSnippet } from '../integrations/direct-video.js';

const tagsOf = (text: string) => text.match(/#[\p{L}\p{N}_]+/gu) ?? [];

describe('YouTube captions', () => {
  const caption = youtubeCaption({
    caption: 'He did not see that coming #jynxzi #r6', title: 'He did not see that coming', creatorName: 'Jynxzi',
    category: 'FUNNY', seed: 'clip-1',
  });
  const [title, ...description] = caption.split('\n');

  it('puts an emoji, the headline and about 3 hashtags in a title YouTube takes', () => {
    expect(title).toMatch(/^\p{Extended_Pictographic}/u);
    expect(title).toContain('He did not see that coming');
    expect(tagsOf(title!)).toHaveLength(TITLE_HASHTAGS);
    expect(title!.length).toBeLessThanOrEqual(100);
  });

  it('writes a description with emoji lines, the creator and about 10 relevant hashtags', () => {
    const body = description.join('\n');
    expect(body).toMatch(/\p{Extended_Pictographic}/u);
    expect(body).toContain('Jynxzi');
    const tags = tagsOf(body);
    expect(tags.length).toBeGreaterThanOrEqual(10);
    expect(tags.length).toBeLessThanOrEqual(12);
    expect(tags.slice(0, 2)).toEqual(['#jynxzi', '#r6']);
    expect(tags).toContain('#funny');
    expect(new Set(tags.map((t) => t.toLowerCase())).size).toBe(tags.length);
  });

  it('is the same for the same clip', () => {
    expect(youtubeCaption({ caption: 'He did not see that coming', title: 'x', creatorName: 'Jynxzi', category: 'FUNNY', seed: 'clip-1' }))
      .toBe(youtubeCaption({ caption: 'He did not see that coming', title: 'x', creatorName: 'Jynxzi', category: 'FUNNY', seed: 'clip-1' }));
  });

  it('drops title hashtags, then shortens, to stay within 100 characters', () => {
    const long = youtubeTitle('😂', 'word '.repeat(19).trim(), ['#one', '#two', '#three']);
    expect(long.length).toBeLessThanOrEqual(100);
    expect(youtubeTitle('😂', 'w'.repeat(120), []).length).toBeLessThanOrEqual(100);
  });

  it('writes every hashtag in small letters', () => {
    const tags = youtubeHashtags({ given: ['#IShowSpeed', '#ishowspeed', '#GTA6'], creatorName: 'Kai Cenat', category: 'FUNNY', title: 'Insane Fortnite' });
    expect(tags.slice(0, 2)).toEqual(['#ishowspeed', '#gta6']);
    expect(tags.every((t) => t === t.toLowerCase())).toBe(true);
    const base = { template: '{hook} {tags}', title: 'Win', tags: ['#BigWin'], clipId: 'c', trends: null };
    expect(postCaption({ ...base, platform: 'TIKTOK' }).captionText).toBe('Win #bigwin');
  });

  it('takes title words but no filler words as hashtags', () => {
    const tags = youtubeHashtags({ given: [], creatorName: 'Kai Cenat', category: 'OTHER', title: 'That was the craziest fortnite ending' });
    expect(tags).toContain('#kaicenat');
    expect(tags).toContain('#fortnite');
    expect(tags).not.toContain('#that');
  });

  it('applies to YouTube posts only', () => {
    const base = { template: '{hook} {tags}', title: 'Clutch win', tags: ['#speed'], clipId: 'c', trends: null, creatorName: 'Speed', category: 'GAMEPLAY' };
    expect(postCaption({ ...base, platform: 'TIKTOK' }).captionText).toBe('Clutch win #speed');
    expect(postCaption({ ...base, platform: 'YOUTUBE_SHORTS' }).captionText.split('\n')[0]).toMatch(/Clutch win #speed/);
  });

  it('keeps the caption as the rules gave it when the layout is refused', () => {
    const text = postCaption({ template: '{hook}', title: 'Clutch win', tags: [], clipId: 'c', trends: null, platform: 'YOUTUBE_SHORTS',
      accept: (c) => !c.includes('\n') }).captionText;
    expect(text).toBe('Clutch win');
  });

  it('uploads the first line as the title and the rest as the description', () => {
    expect(youtubeSnippet(caption)).toEqual({ title, description: description.join('\n').trim() });
    expect(youtubeSnippet('One line #a')).toEqual({ title: 'One line #a', description: 'One line #a' });
  });
});
