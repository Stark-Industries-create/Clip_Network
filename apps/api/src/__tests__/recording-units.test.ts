import { describe, expect, it } from 'vitest';
import { captionDownloadArgs, captionFileLanguage, captionLanguages, chooseCaptionFile, isCaptionRateLimited, parseJson3Words, punctuateByPauses } from '../engines/editing/recording-analysis.js';
import { clipLanguage } from '../engines/editing/render-clip.js';
import { channelSlug, parseListingLine, recordingUrls } from '../engines/editing/recording-sources.js';

describe('Twitch and Kick recording discovery', () => {
  it('reads channel slugs only from real Twitch and Kick channel URLs', () => {
    expect(channelSlug('TWITCH', 'https://www.twitch.tv/NASA')).toBe('nasa');
    expect(channelSlug('TWITCH', 'https://twitch.tv/nasa/videos')).toBe('nasa');
    expect(channelSlug('KICK', 'https://kick.com/xqc')).toBe('xqc');
    expect(channelSlug('KICK', 'https://www.twitch.tv/xqc')).toBeNull();
    expect(channelSlug('TWITCH', 'https://www.twitch.tv/videos/2920156347')).toBeNull();
    expect(recordingUrls('TWITCH', 'nasa').list).toBe('https://www.twitch.tv/nasa/videos?filter=archives&sort=time');
    expect(recordingUrls('KICK', 'xqc').live).toBe('https://kick.com/xqc');
  });

  it('parses listing lines into recordings, rejecting foreign ids', () => {
    expect(parseListingLine('TWITCH', 'nasa', '["v2920156347","U.S. Spacewalk 101",null]')).toMatchObject({
      externalVideoId: 'v2920156347', videoUrl: 'https://www.twitch.tv/videos/2920156347', title: 'U.S. Spacewalk 101', streamStatus: 'REPLAY',
    });
    const kick = parseListingLine('KICK', 'xqc', '["01a204bb-f2e0-7379-bdd1-a56390f10160","GTA",1795375756]');
    expect(kick).toMatchObject({ videoUrl: 'https://kick.com/xqc/videos/01a204bb-f2e0-7379-bdd1-a56390f10160' });
    expect(kick!.publishedAt.getTime()).toBe(1795375756000);
    // Twitch's listing has no date: the broadcast start comes from the thumbnail URL.
    const vod = parseListingLine('TWITCH', 'lacy', JSON.stringify(['v2939638120', 'GTA', null,
      'https://static-cdn.jtvnw.net/cf_vods/d2nvs31859zcd8/893a544b7665ec396b5e_lacy_317959676791_1795550348//thumb/thumb0-320x180.jpg', 25064]));
    expect(vod!.publishedAt.getTime()).toBe(1795550348000);
    expect(vod!.durationSec).toBe(25064);
    expect(vod!.thumbnailUrl).toContain('thumb0-320x180.jpg');
    expect(parseListingLine('TWITCH', 'lacy', JSON.stringify(['v2939638122', 'GTA', null,
      'https://static-cdn.jtvnw.net/cf_vods/d2/a_lacy_1_1795550348//thumb/thumb0-0x0.jpg', 60]))!.thumbnailUrl).toContain('thumb0-1280x720.jpg');
    // Twitch's question mark for a recording still being processed is not its picture.
    expect(parseListingLine('TWITCH', 'lacy', JSON.stringify(['v2939638121', 'GTA', null,
      'https://vod-secure.twitch.tv/_404/404_processing_%{width}x%{height}.png', 60]))!.thumbnailUrl).toBeNull();
    expect(parseListingLine('TWITCH', 'nasa', '["../../etc","x",null]')).toBeNull();
    expect(parseListingLine('KICK', 'xqc', '[download] something')).toBeNull();
  });
});

describe('Caption-first analysis', () => {
  it('reads per-word times from an automatic json3 track and line times from a manual one', () => {
    const auto = parseJson3Words({ events: [
      { tStartMs: 96240, dDurationMs: 4000, segs: [{ utf8: 'and' }, { utf8: ' so', tOffsetMs: 199 }, { utf8: ' tell', tOffsetMs: 559 }] },
      { tStartMs: 98000, segs: [{ utf8: '\n' }] },
    ] });
    expect(auto.map(w => [w.text, w.startSec])).toEqual([['and', 96.24], ['so', 96.439], ['tell', 96.799]]);
    expect(auto[0]!.endSec).toBeCloseTo(96.439);
    expect(auto[2]!.endSec).toBeCloseTo(100.24);
    const manual = parseJson3Words({ events: [{ tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: 'Hello there.' }] }] });
    expect(manual.map(w => w.text)).toEqual(['Hello', 'there.']);
    expect(manual[1]!.endSec).toBeCloseTo(2);
    expect(parseJson3Words(null)).toEqual([]);
  });

  it('reads a styled track once: no pen-layer repeats, no zero-width words', () => {
    // A MrBeast upload: each line twice (pens 3 and 4), padded with zero-width spaces.
    const line = (pen: number) => ({ tStartMs: 126434, dDurationMs: 933, segs: [
      { utf8: '\u200B', pPenId: 1 }, { utf8: '\u200B' }, { utf8: "\u200B \u200BI'm ", pPenId: pen }, { utf8: 'here ', tOffsetMs: 160, pPenId: pen },
      { utf8: 'in ', tOffsetMs: 350, pPenId: pen }, { utf8: 'a ', tOffsetMs: 470, pPenId: pen }, { utf8: 'hospital.', tOffsetMs: 550, pPenId: pen },
      { utf8: '\u200B \u200B', tOffsetMs: 551, pPenId: pen }, { utf8: '\u200B', tOffsetMs: 552, pPenId: 1 },
    ] });
    const words = parseJson3Words({ events: [line(3), line(4)] });
    expect(words.map(w => w.text)).toEqual(["I'm", 'here', 'in', 'a', 'hospital.']);
    expect(words[1]!.startSec).toBeCloseTo(126.594);
    // Joiners spell words (Persian ZWNJ, emoji ZWJ) and stay.
    const persian = parseJson3Words({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'می\u200Cخواهم' }] }] });
    expect(persian.map(w => w.text)).toEqual(['می\u200Cخواهم']);
  });

  it('marks sentence edges at pauses when automatic captions have no punctuation', () => {
    const cues = punctuateByPauses([
      { startSec: 0, endSec: 2, text: 'and so tell me' },
      { startSec: 2.1, endSec: 3, text: 'how it works' },
      { startSec: 4, endSec: 5, text: 'well it is simple' },
    ]);
    expect(cues.map(c => c.text)).toEqual(['And so tell me', 'how it works.', 'Well it is simple.']);
    const already = [{ startSec: 0, endSec: 1, text: 'Done.' }];
    expect(punctuateByPauses(already)).toBe(already);
    // One abbreviation among many unpunctuated lines does not make automatic captions punctuated.
    const auto = Array.from({ length: 40 }, (_, i) => ({ startSec: i * 2, endSec: i * 2 + (i % 4 === 3 ? 1 : 1.9), text: i === 7 ? 'wake up at 5 a.m.' : 'and then we talked' }));
    const marked = punctuateByPauses(auto);
    expect(marked).not.toBe(auto);
    expect(marked.filter(c => c.text.endsWith('.')).length).toBeGreaterThan(5);
  });

  it('requests the spoken-language transcript, never a machine translation', () => {
    expect(captionLanguages('auto')).toBe('.*-orig');
    expect(captionLanguages('ne')).toBe('ne,ne-orig');
  });

  it('asks an auto-dubbed video for its own language, not every dub', () => {
    expect(captionLanguages('auto', 'en-US')).toBe('en,en-orig');
    expect(captionLanguages('auto', null)).toBe('.*-orig');
    expect(captionLanguages('auto', 'not a language')).toBe('.*-orig');
    expect(captionLanguages('ne', 'en-US')).toBe('ne,ne-orig');
  });

  it('never reads a dub track when several automatic tracks came back', () => {
    expect(chooseCaptionFile(['captions.ar-orig.json3', 'captions.bn-orig.json3', 'captions.en-orig.json3'])).toBeNull();
    expect(chooseCaptionFile(['captions.en-orig.json3', 'audio.wav'])).toBe('captions.en-orig.json3');
    expect(chooseCaptionFile(['captions.en-orig.json3', 'captions.en.json3'])).toBe('captions.en.json3');
    expect(chooseCaptionFile([])).toBeNull();
  });

  it('keeps downloading the other caption tracks when YouTube refuses one, and shows the refusal', () => {
    const args = captionDownloadArgs(['-m', 'yt_dlp', '--no-warnings', '--proxy', 'http://warp:1080'], 'en,en-orig', 'https://www.youtube.com/watch?v=abc');
    expect(args).toContain('--ignore-errors');
    expect(args).not.toContain('--no-warnings');
    expect(args).toEqual(expect.arrayContaining(['--proxy', 'http://warp:1080', '--sub-langs', 'en,en-orig']));
    expect(args.at(-1)).toBe('https://www.youtube.com/watch?v=abc');
    expect(isCaptionRateLimited("WARNING: Unable to download video subtitles for 'en': HTTP Error 429: Too Many Requests")).toBe(true);
    expect(isCaptionRateLimited('ERROR: [youtube] abc: Video unavailable')).toBe(false);
    expect(isCaptionRateLimited('')).toBe(false);
  });
});

describe('FFmpeg whisper filter output', () => {
  it('reads lines whose spoken text contains unescaped quotes instead of failing the clip', async () => {
    const { parseWhisperFilterLine } = await import('../engines/editing/speech-timing.js');
    expect(parseWhisperFilterLine('{"start":120,"end":480,"text":" hello"}')).toEqual({ start: 120, end: 480, text: ' hello' });
    expect(parseWhisperFilterLine('{"start":500,"end":900,"text":" "Voyager""}')).toEqual({ start: 500, end: 900, text: ' "Voyager"' });
    expect(parseWhisperFilterLine('')).toBeNull();
    expect(parseWhisperFilterLine('garbage')).toBeNull();
  });
});

describe('Analysis failure reasons', () => {
  it('turns tool errors into reasons users can act on', async () => {
    const { describeAnalysisError } = await import('../engines/editing/source-automation.js');
    expect(describeAnalysisError(new Error("ERROR: [youtube] x: Sign in to confirm you're not a bot"))).toMatch(/sign-in check/);
    expect(describeAnalysisError(new Error('ERROR: Private video. Sign in if you have been granted access'))).toMatch(/private, members-only or removed/);
    expect(describeAnalysisError(new Error('HTTP Error 429: Too Many Requests'))).toMatch(/limiting downloads/);
    expect(describeAnalysisError(new Error('something else'))).toBe("We could not finish checking this recording. We'll try again automatically.");
    expect(describeAnalysisError(new Error('The English-only whisper model cannot transcribe "ne". Configure a multilingual model.')))
      .toBe("We can't make captions in this language yet. Contact support.");
  });
});

describe('Creator handles', () => {
  it('accepts channel names from URLs, drops a leading @, and rejects anything else', async () => {
    const { CreateCreatorRequestSchema } = await import('@clip-network/shared');
    const base = { displayName: 'Some Creator', platform: 'YOUTUBE', channelUrl: 'https://www.youtube.com/@some.creator-1' };
    const handle = (value: string) => CreateCreatorRequestSchema.safeParse({ ...base, handle: value });
    expect(handle('  @some.creator-1_x ').data?.handle).toBe('some.creator-1_x');
    expect(handle('bad handle!!').success).toBe(false);
    expect(handle('a').success).toBe(false);
    expect(handle('bad handle!!').error?.issues[0]?.message).toBe('Use the channel name from its URL — letters, numbers, _ . - only.');
  });

  it('reports missing or short fields in plain English, not validator wording', async () => {
    const { CreateCreatorRequestSchema } = await import('@clip-network/shared');
    const result = CreateCreatorRequestSchema.safeParse({ handle: 'someone', displayName: 'X', platform: 'TWITCH' });
    const fieldErrors = result.error?.flatten().fieldErrors as Record<string, string[]> | undefined;
    expect(fieldErrors?.['displayName']?.[0]).toBe('Use at least 2 characters.');
    expect(fieldErrors?.['channelUrl']?.[0]).toBe('This field is required.');
  });
});

describe('Clip titles', () => {
  it('titles each clip from its own words, not the recording title', async () => {
    const { clipTitle } = await import('../engines/editing/source-automation.js');
    const source = 'THE EYES OF GHANA (Full Film)';
    expect(clipTitle('So um we landed in Accra this morning. Can you believe this crowd is waiting for me? Let us go.', source))
      .toBe('Can you believe this crowd is waiting for me?');
    expect(clipTitle('And this is the oldest market in the whole country, it has been here for 300 years.', source))
      .toBe('This is the oldest market in the whole country, it has been here for…');
    expect(clipTitle('uh yeah', source)).toBe(source);
  });
});

describe('Clip title cleanup', () => {
  it('drops caption markers and leading filler', async () => {
    const { clipTitle } = await import('../engines/editing/source-automation.js');
    expect(clipTitle('>> And why do you always keep the lights on at night?', 'Source')).toBe('Why do you always keep the lights on at night?');
    expect(clipTitle('[Music] So the mission took forty nine years to reach one light day.', 'Source')).toBe('The mission took forty nine years to reach one light day');
  });
});

describe('One caption language for a whole recording', () => {
  it('reads the language of the caption track that was used', () => {
    expect(captionFileLanguage('captions.en.json3')).toBe('en');
    expect(captionFileLanguage('captions.hi-orig.json3')).toBe('hi');
    expect(captionFileLanguage('captions.en-US.json3')).toBe('en');
    expect(captionFileLanguage('transcript.json')).toBeNull();
  });

  it('transcribes every clip in the language fixed for its recording, never a fresh guess', () => {
    expect(clipLanguage('es', '{"detectedLanguage":"en"}')).toBe('es');
    expect(clipLanguage('auto', '{"detectedLanguage":"en"}')).toBe('en');
    expect(clipLanguage('auto', { detectedLanguage: 'hi' })).toBe('hi');
    expect(clipLanguage('auto', '{}')).toBe('auto');
    expect(clipLanguage('auto', 'not json')).toBe('auto');
    expect(clipLanguage(null, '{"detectedLanguage":"<script>"}')).toBe('auto');
  });
});
