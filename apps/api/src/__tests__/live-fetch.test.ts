import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  downloadLiveSegments, LiveBlockedError, liveEdgeSec, NotLiveError, oldestServedSeq, parseLivePlaylist, probeLiveStream, readLivePlaylist, segmentRange,
  segmentUrl, type RunLike,
} from '../engines/editing/live-fetch.js';
import { createRecordingAnalyzer, LIVE_ENDED_REASON } from '../engines/editing/recording-analysis.js';
import { YOUTUBE_BLOCKED_REASON } from '../engines/editing/yt-dlp-access.js';

/**
 * A fake live stream on a local server: segments of 2 s, the playlist lists sequence 600 to 609 (the live edge), and
 * the DVR serves sequence 37 onwards. Segment 55 answers 401 the first time (the rate limit), then works.
 */
const OLDEST = 37;
let server: Server;
let base = '';
const requests: { seq: number; at: number }[] = [];
let flaky55 = true;

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/live/index.m3u8') {
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.end(['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:600',
        ...Array.from({ length: 10 }, (_, i) => `#EXTINF:2.0,\n${base}/videoplayback/sq/${600 + i}/goap/x`)].join('\n'));
      return;
    }
    const match = /\/sq\/(\d+)\//.exec(url.pathname);
    if (!match) { res.statusCode = 404; res.end(); return; }
    const seq = Number(match[1]);
    requests.push({ seq, at: Date.now() });
    if (seq < OLDEST || seq > 609) { res.statusCode = 404; res.end(); return; }
    if (seq === 55 && flaky55) { flaky55 = false; res.statusCode = 401; res.end(); return; }
    res.end(`segment-${seq};`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** Plain fetch to the local server: what youTubeFetch does with no proxy configured. */
const fetchLocal = (url: string, init?: RequestInit) => fetch(url, init);
const fastSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.min(ms, 5)));

describe('live fetch', () => {
  it('reads the segment length and the live edge from the playlist, and refuses an ended one', () => {
    const list = parseLivePlaylist('#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXT-X-MEDIA-SEQUENCE:120\n#EXTINF:5,\nhttps://x.example/videoplayback/sq/120/a\n#EXTINF:5,\nhttps://x.example/videoplayback/sq/121/a');
    expect(list).toMatchObject({ segmentSec: 5, firstSeq: 120, lastSeq: 121 });
    expect(liveEdgeSec(list)).toBe(610);
    expect(segmentUrl(list.template, 7)).toBe('https://x.example/videoplayback/sq/7/a');
    // Stream time is sequence x segment length: [100, 120) of 2-second segments is sequence 50 to 59.
    expect(segmentRange({ segmentSec: 2, lastSeq: 1000 }, 100, 120)).toEqual({ first: 50, end: 60 });
    // Never past the live edge.
    expect(segmentRange({ segmentSec: 2, lastSeq: 55 }, 100, 120)).toEqual({ first: 50, end: 56 });
    expect(() => parseLivePlaylist('#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\nhttps://x.example/sq/0/a\n#EXT-X-ENDLIST'))
      .toThrow(NotLiveError);
  });

  it('finds the live edge and how far back the DVR reaches, through the injected fetch only', async () => {
    let fetched = 0;
    const counted = (url: string, init?: RequestInit) => { fetched++; return fetchLocal(url, init); };
    // yt-dlp is asked for the playlist with the YouTube access arguments; here it answers with the local playlist.
    const calls: (readonly string[])[] = [];
    const run: RunLike = async (_file, args) => { calls.push(args); return { stdout: `${base}/live/index.m3u8\n`, stderr: '' }; };
    const probe = await probeLiveStream('https://www.youtube.com/watch?v=abcdefghijk', { fetch: counted, run, sleep: fastSleep });
    expect(calls[0]).toEqual(expect.arrayContaining(['-f', 'ba[protocol^=m3u8]/233/234', '-g', 'https://www.youtube.com/watch?v=abcdefghijk']));
    expect(probe).toMatchObject({ edgeSec: 1220, segmentSec: 2, dvrStartSec: OLDEST * 2 });
    expect(fetched).toBeGreaterThan(1);
    const list = await readLivePlaylist(`${base}/live/index.m3u8`, { fetch: fetchLocal });
    expect(await oldestServedSeq(list, { fetch: fetchLocal, sleep: fastSleep })).toBe(OLDEST);
  });

  it('keeps one proxy from the yt-dlp call to the end of the probe, even when the current one changes', async () => {
    const saved = process.env['YTDLP_PROXY'];
    process.env['YTDLP_PROXY'] = 'http://first.example:1080,http://second.example:1080';
    try {
      const calls: (readonly string[])[] = [];
      const run: RunLike = async (_file, args) => {
        calls.push(args);
        // YouTube benches the first proxy after it handed out the playlist: the probe must not switch.
        process.env['YTDLP_PROXY'] = 'http://second.example:1080';
        return { stdout: `${base}/live/index.m3u8\n`, stderr: '' };
      };
      const probe = await probeLiveStream('https://www.youtube.com/watch?v=abcdefghijk', { fetch: fetchLocal, run, sleep: fastSleep });
      expect(calls[0]).toEqual(expect.arrayContaining(['--proxy', 'http://first.example:1080']));
      expect(probe.proxy).toBe('http://first.example:1080');
    } finally {
      if (saved === undefined) delete process.env['YTDLP_PROXY']; else process.env['YTDLP_PROXY'] = saved;
    }
  });

  it('downloads a window by segment number at a steady pace, retrying a refused segment, in stream order', async () => {
    requests.length = 0;
    flaky55 = true;
    const list = await readLivePlaylist(`${base}/live/index.m3u8`, { fetch: fetchLocal });
    const dir = await mkdtemp(join(tmpdir(), 'live-fetch-test-'));
    try {
      const { first, end } = segmentRange(list, 100, 140);
      const started = Date.now();
      const files = await downloadLiveSegments(list, first, end, dir, 'a', { fetch: fetchLocal, perSecond: 25 });
      // Anchoring: [100, 140) of 2-second segments is sequence 50 to 69, in order.
      expect(files).toHaveLength(20);
      expect(await readFile(files[0]!, 'utf8')).toBe('segment-50;');
      expect(await readFile(files[19]!, 'utf8')).toBe('segment-69;');
      expect(await readFile(files[5]!, 'utf8')).toBe('segment-55;');
      // The first round: 20 requests at 25 a second, so never a burst. Each gap is about 40 ms.
      const firstRound = requests.slice(0, 20);
      expect(firstRound.map((r) => r.seq)).toEqual(Array.from({ length: 20 }, (_, i) => 50 + i));
      expect(firstRound.at(-1)!.at - firstRound[0]!.at).toBeGreaterThanOrEqual(19 * 40 * 0.85);
      // Segment 55 was asked for again after the 401.
      expect(requests.filter((r) => r.seq === 55)).toHaveLength(2);
      expect(Date.now() - started).toBeGreaterThanOrEqual(19 * 40 * 0.85);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('gives up on a window with segments the server no longer serves', async () => {
    const list = await readLivePlaylist(`${base}/live/index.m3u8`, { fetch: fetchLocal });
    const dir = await mkdtemp(join(tmpdir(), 'live-fetch-test-'));
    try {
      await expect(downloadLiveSegments(list, 30, 40, dir, 'a', { fetch: fetchLocal, perSecond: 40, sleep: fastSleep }))
        .rejects.toThrow('7 live segments could not be fetched');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('analyses a live window instead of waiting for the replay, and says why when the stream is not served live', async () => {
    const storage = { endpoint: 'https://storage.example', bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'us-east-1' };
    const windows: [number, number][] = [];
    const request = {
      platform: 'YOUTUBE', videoUrl: 'https://www.youtube.com/watch?v=abcdefghijk', title: 'Live', spokenLanguage: 'en',
      requiredTopics: [], bannedKeywords: [], score: () => 50, maxRecordingSec: 3600,
      segment: { startSec: 0, endSec: 1200 }, live: { edgeSec: 1400 },
    };
    const ended = createRecordingAnalyzer({ modelPath: 'model.bin', fetchLiveAudio: async (_url, from, to) => {
      windows.push([from, to]);
      throw new NotLiveError('ended');
    } });
    // Not "still live or processing": the window itself was asked for, and only then found not to be live.
    expect(await ended(request, storage, 'shared/x')).toEqual({ status: 'NOT_READY', reason: LIVE_ENDED_REASON });
    expect(windows).toEqual([[0, 1200]]);
    const blocked = createRecordingAnalyzer({ modelPath: 'model.bin', fetchLiveAudio: async () => { throw new LiveBlockedError('bot check'); } });
    expect(await blocked(request, storage, 'shared/x')).toEqual({ status: 'NOT_READY', reason: YOUTUBE_BLOCKED_REASON, blocked: true });
  });

  it('refuses a part that is not in the recording instead of analysing the whole recording', async () => {
    const storage = { endpoint: 'https://storage.example', bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'us-east-1' };
    let fetched = false;
    const analyzer = createRecordingAnalyzer({ modelPath: 'model.bin', fetchLiveAudio: async () => { fetched = true; throw new NotLiveError('x'); } });
    const outcome = await analyzer({
      platform: 'YOUTUBE', videoUrl: 'https://www.youtube.com/watch?v=abcdefghijk', title: 'Live', spokenLanguage: 'en',
      requiredTopics: [], bannedKeywords: [], score: () => 50, maxRecordingSec: 3600,
      segment: { startSec: 1380, endSec: 2000 }, live: { edgeSec: 1400 },
    }, storage, 'shared/x');
    expect(outcome).toMatchObject({ status: 'NOT_READY', permanent: true });
    expect(fetched).toBe(false);
  });
});
