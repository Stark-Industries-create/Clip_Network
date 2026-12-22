import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  downloadHlsMedia, downloadHlsSection, hlsAudioPlaylist, hlsCutArgs, isHlsMediaUrl, parseHlsPlaylist, pickHlsSegments, type HlsSegment,
} from '../engines/editing/fast-section.js';

const PLAYLIST = [
  '#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:13', '#EXT-X-MEDIA-SEQUENCE:0',
  '#EXTINF:10.000,', '0.ts', '#EXTINF:10.700,', '1-muted.ts', '#EXTINF:11.116,', '2.ts', '#EXTINF:10.000,', '3.ts',
  '#EXT-X-ENDLIST',
].join('\n');

/** The shape of Twitch's newer recordings: fMP4 fragments after one init segment. */
const FMP4_PLAYLIST = [
  '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:12', '#EXT-X-PLAYLIST-TYPE:EVENT', '#EXT-X-MEDIA-SEQUENCE:0',
  '#EXT-X-TWITCH-ELAPSED-SECS:0.000', '#EXT-X-MAP:URI="init-0.mp4"',
  '#EXTINF:10.000,', '0.mp4', '#EXTINF:10.000,', '1.mp4', '#EXTINF:10.000,', '2.mp4', '#EXT-X-ENDLIST',
].join('\n');

describe('HLS sections (Twitch, Kick)', () => {
  it('reads segment times from a media playlist', () => {
    const segments = parseHlsPlaylist(PLAYLIST);
    expect(segments.map((s) => s.uri)).toEqual(['0.ts', '1-muted.ts', '2.ts', '3.ts']);
    expect(segments[2]!.startSec).toBeCloseTo(20.7);
    expect(pickHlsSegments(segments, 12, 25)).toMatchObject({ startSec: 10, segments: [{ uri: '1-muted.ts' }, { uri: '2.ts' }] });
    expect(pickHlsSegments(segments, 50, 60)).toBeNull();
  });

  it('refuses playlists it cannot join', () => {
    expect(() => parseHlsPlaylist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow.m3u8')).toThrow('Master playlist');
    expect(() => parseHlsPlaylist('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:4,\na.ts')).toThrow('Encrypted');
    expect(() => parseHlsPlaylist('#EXTM3U\n#EXT-X-MAP:URI="init.mp4",BYTERANGE="700@0"\n#EXTINF:4,\na.m4s')).toThrow('Unsupported');
    expect(() => parseHlsPlaylist('#EXTM3U\n#EXT-X-BYTERANGE:100@0\n#EXTINF:4,\na.ts')).toThrow('Unsupported');
    expect(() => parseHlsPlaylist('#EXTM3U\na.ts')).toThrow('without a length');
    expect(() => parseHlsPlaylist('not a playlist')).toThrow('Not an HLS playlist');
    const jump = parseHlsPlaylist('#EXTM3U\n#EXTINF:4,\na.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:4,\nb.ts');
    expect(pickHlsSegments(jump, 1, 6)).toBeNull();
    expect(pickHlsSegments(jump, 4.5, 6)).not.toBeNull();
  });

  it('reads fMP4 playlists (EXT-X-MAP), as Twitch serves newer recordings', () => {
    const segments = parseHlsPlaylist(FMP4_PLAYLIST);
    expect(segments.map((s) => [s.uri, s.map])).toEqual([['0.mp4', 'init-0.mp4'], ['1.mp4', 'init-0.mp4'], ['2.mp4', 'init-0.mp4']]);
    expect(segments.some((s) => s.discontinuity)).toBe(false);
    // A new init segment cannot be joined to the fragments before it.
    const changed = parseHlsPlaylist('#EXTM3U\n#EXT-X-MAP:URI="a.mp4"\n#EXTINF:4,\n0.mp4\n#EXT-X-MAP:URI="b.mp4"\n#EXTINF:4,\n1.mp4');
    expect(pickHlsSegments(changed, 1, 6)).toBeNull();
    expect(pickHlsSegments(changed, 4.5, 6)).toMatchObject({ segments: [{ uri: '1.mp4', map: 'b.mp4' }] });
  });

  it('writes the init segment once, before the fMP4 fragments', async () => {
    const base = 'https://d2vi6trrdongqn.cloudfront.net/vod/1080p60/';
    const fetchImpl = (async (input: string | URL) => {
      const url = String(input);
      if (url === `${base}index-dvr.m3u8`) return new Response(FMP4_PLAYLIST);
      await new Promise((resolve) => setTimeout(resolve, url.endsWith('init-0.mp4') ? 20 : 1));
      return new Response(`[${url.slice(base.length)}]`);
    }) as typeof fetch;
    const dir = await mkdtemp(join(tmpdir(), 'hls-fmp4-'));
    try {
      const section = join(dir, 'section.ts');
      expect(await downloadHlsSection(`${base}index-dvr.m3u8`, 12, 25, section, { fetchImpl, connections: 4 })).toBe(10);
      expect(await readFile(section, 'utf8')).toBe('[init-0.mp4][1.mp4][2.mp4]');
      const whole = join(dir, 'audio.ts');
      await downloadHlsMedia(`${base}index-dvr.m3u8`, whole, { fetchImpl, connections: 4 });
      expect(await readFile(whole, 'utf8')).toBe('[init-0.mp4][0.mp4][1.mp4][2.mp4]');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses an init segment off the CDN', async () => {
    const fetchImpl = (async () => new Response('#EXTM3U\n#EXT-X-MAP:URI="https://evil.example/init.mp4"\n#EXTINF:10,\n0.mp4')) as typeof fetch;
    await expect(downloadHlsSection('https://d1.cloudfront.net/index.m3u8', 0, 5, join(tmpdir(), 'never.ts'), { fetchImpl }))
      .rejects.toThrow('not on the media CDN');
  });

  it('only fetches from the platforms\' video CDNs over https', () => {
    expect(isHlsMediaUrl('https://d2nvs31859zcd8.cloudfront.net/x/chunked/index-muted-K5.m3u8')).toBe(true);
    expect(isHlsMediaUrl('https://video-weaver.fra05.hls.ttvnw.net/v1/playlist/x.m3u8')).toBe(true);
    expect(isHlsMediaUrl('http://d2nvs31859zcd8.cloudfront.net/x.m3u8')).toBe(false);
    expect(isHlsMediaUrl('https://evil.example/x.cloudfront.net.m3u8')).toBe(false);
    expect(isHlsMediaUrl('https://user:pw@d2nvs31859zcd8.cloudfront.net/x.m3u8')).toBe(false);
    expect(isHlsMediaUrl('https://d2nvs31859zcd8.cloudfront.net:8443/x.m3u8')).toBe(false);
  });

  it('joins the covering segments in order, fetched in parallel', async () => {
    const base = 'https://d2nvs31859zcd8.cloudfront.net/vod/chunked/';
    const fetchImpl = (async (input: string | URL) => {
      const url = String(input);
      if (url === `${base}index.m3u8`) return new Response(PLAYLIST);
      const name = url.slice(base.length);
      // The first segment answers last: the file must still be in playlist order.
      await new Promise((resolve) => setTimeout(resolve, name.startsWith('1') ? 20 : 1));
      return new Response(`[${name}]`);
    }) as typeof fetch;
    const dir = await mkdtemp(join(tmpdir(), 'hls-'));
    try {
      const path = join(dir, 'joined.ts');
      const startSec = await downloadHlsSection(`${base}index.m3u8`, 12, 25, path, { fetchImpl, connections: 4 });
      expect(startSec).toBe(10);
      expect(await readFile(path, 'utf8')).toBe('[1-muted.ts][2.ts]');
      // Kept from the segment's start: a seek while copying would lose the picture up to the next keyframe.
      const args = hlsCutArgs({ path, startSec }, 25, 'source.mp4');
      expect(args).toEqual(expect.arrayContaining(['-t', '15.000']));
      expect(args).not.toContain('-ss');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('takes Twitch audio-only HLS as a parallel download, and nothing else', () => {
    const url = 'https://d2nvs31859zcd8.cloudfront.net/x/audio_only/index-muted-K5.m3u8';
    expect(hlsAudioPlaylist(['Audio_Only', 'm3u8_native', 'mp4', 'NA', url])).toBe(url);
    expect(hlsAudioPlaylist(['139', 'https', 'm4a', '100', 'https://rr1.googlevideo.com/x'])).toBeNull();
    expect(hlsAudioPlaylist(['Audio_Only', 'm3u8_native', 'mp4', 'NA', 'https://evil.example/a.m3u8'])).toBeNull();
    expect(hlsAudioPlaylist(['null', '', '', '', ''])).toBeNull();
  });

  it('writes a whole stream in playlist order across batches', async () => {
    const base = 'https://d2nvs31859zcd8.cloudfront.net/vod/audio_only/';
    const count = 150;
    const playlist = ['#EXTM3U', ...Array.from({ length: count }, (_, i) => [`#EXTINF:10,`, `${i}.ts`]).flat(), '#EXT-X-ENDLIST'].join('\n');
    const fetchImpl = (async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('index.m3u8')) return new Response(playlist);
      const n = Number(url.slice(base.length, -3));
      await new Promise((resolve) => setTimeout(resolve, (count - n) % 7));
      return new Response(`${n},`);
    }) as typeof fetch;
    const dir = await mkdtemp(join(tmpdir(), 'hls-all-'));
    try {
      const path = join(dir, 'audio.ts');
      const bytes = await downloadHlsMedia(`${base}index.m3u8`, path, { fetchImpl, connections: 8 });
      const text = await readFile(path, 'utf8');
      expect(text).toBe(Array.from({ length: count }, (_, i) => `${i},`).join(''));
      expect(bytes).toBe(text.length);
      await expect(downloadHlsMedia(`${base}index.m3u8`, path, { fetchImpl, maxBytes: 10 })).rejects.toThrow('too large');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses a segment that points off the CDN', async () => {
    const fetchImpl = (async () => new Response('#EXTM3U\n#EXTINF:10,\nhttps://169.254.169.254/latest.ts')) as typeof fetch;
    await expect(downloadHlsSection('https://d1.cloudfront.net/index.m3u8', 0, 5, join(tmpdir(), 'never.ts'), { fetchImpl }))
      .rejects.toThrow('not on the media CDN');
  });
});

describe('HLS section properties', () => {
  const segmentsArb = fc.array(fc.record({
    durationSec: fc.double({ min: 0.5, max: 15, noNaN: true }),
    discontinuity: fc.boolean(),
  }), { minLength: 1, maxLength: 60 }).map((list) => {
    let time = 0;
    return list.map(({ durationSec, discontinuity }, i): HlsSegment => {
      const segment = { uri: `${i}.ts`, startSec: time, durationSec, discontinuity };
      time += durationSec;
      return segment;
    });
  });

  it('a written playlist parses back to the same segments', () => {
    fc.assert(fc.property(segmentsArb, (segments) => {
      const text = ['#EXTM3U', ...segments.flatMap((s) => [
        ...(s.discontinuity ? ['#EXT-X-DISCONTINUITY'] : []), `#EXTINF:${s.durationSec},`, s.uri,
      ])].join('\n');
      const parsed = parseHlsPlaylist(text);
      expect(parsed.map((s) => [s.uri, s.durationSec, s.discontinuity])).toEqual(segments.map((s) => [s.uri, s.durationSec, s.discontinuity]));
      parsed.forEach((s, i) => expect(s.startSec).toBeCloseTo(segments[i]!.startSec, 6));
    }));
  });

  it('picked segments are contiguous, cover the section and contain no timestamp jump', () => {
    fc.assert(fc.property(segmentsArb, fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0.01, max: 1, noNaN: true }),
      (segments, fromShare, lengthShare) => {
        const total = segments.at(-1)!.startSec + segments.at(-1)!.durationSec;
        const from = fromShare * total * 0.99;
        const to = Math.min(total, from + lengthShare * (total - from) + 0.001);
        const picked = pickHlsSegments(segments, from, to);
        const covering = segments.filter((s) => s.startSec + s.durationSec > from && s.startSec < to);
        if (covering.slice(1).some((s) => s.discontinuity)) {
          expect(picked).toBeNull();
          return;
        }
        expect(picked).not.toBeNull();
        const chosen = picked!.segments;
        expect(chosen[0]!.startSec).toBeLessThanOrEqual(from);
        expect(chosen.at(-1)!.startSec + chosen.at(-1)!.durationSec).toBeGreaterThanOrEqual(to - 1e-9);
        const first = segments.indexOf(chosen[0]!);
        chosen.forEach((s, i) => expect(s).toBe(segments[first + i]));
        expect(picked!.startSec).toBe(chosen[0]!.startSec);
        const args = hlsCutArgs({ path: 'j', startSec: picked!.startSec }, to, 'o');
        expect(Number(args[args.indexOf('-t') + 1])).toBeGreaterThan(0);
      }));
  });
});
