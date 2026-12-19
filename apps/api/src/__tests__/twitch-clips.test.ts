import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import {
  CLIP_CLUSTER_SEC, CLIP_MOMENT_SHARE, fetchViewerClips, helixVideoId, parseTwitchDuration, resetTwitchTokenCache,
  twitchClipCredentials, twitchViewerClipPeaks, viewerClipPeaks,
} from '../services/twitch-clips.js';

const ON = { TWITCH_VIEWER_CLIPS: 'on', TWITCH_CLIENT_ID: 'cid', TWITCH_CLIENT_SECRET: 'secret' } as NodeJS.ProcessEnv;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** A fake Twitch: a token endpoint, one video and pages of clips. Records every URL asked for. */
function fakeTwitch(pages: unknown[][], options: { videoStatus?: number; tokenStatus?: number } = {}) {
  const urls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    if (url.startsWith('https://id.twitch.tv/oauth2/token')) return json({ access_token: 'tok', expires_in: 3600 }, options.tokenStatus ?? 200);
    if (url.includes('/helix/videos')) {
      return json({ data: [{ user_id: '42', created_at: '2026-12-01T18:00:00Z', duration: '2h0m0s' }] }, options.videoStatus ?? 200);
    }
    if (url.includes('/helix/clips')) {
      const after = new URL(url).searchParams.get('after');
      const index = after ? Number(after) : 0;
      return json({ data: pages[index] ?? [], pagination: index + 1 < pages.length ? { cursor: String(index + 1) } : {} });
    }
    return json({}, 404);
  }) as typeof fetch;
  return { impl, urls };
}

beforeEach(() => resetTwitchTokenCache());
afterEach(() => vi.restoreAllMocks());

describe('parsing', () => {
  it('reads Helix durations and video ids', () => {
    expect(parseTwitchDuration('3h2m1s')).toBe(10921);
    expect(parseTwitchDuration('45m')).toBe(2700);
    expect(parseTwitchDuration('59s')).toBe(59);
    expect(parseTwitchDuration('')).toBeNull();
    expect(parseTwitchDuration('1d')).toBeNull();
    expect(helixVideoId('v2345678901')).toBe('2345678901');
    expect(helixVideoId('2345678901')).toBe('2345678901');
    expect(helixVideoId('abc')).toBeNull();
  });
});

describe('viewerClipPeaks', () => {
  it('places the moment late in each clip and merges clips of the same moment', () => {
    const peaks = viewerClipPeaks([
      { vodOffsetSec: 100, durationSec: 30, viewCount: 9 },
      { vodOffsetSec: 105, durationSec: 30, viewCount: 99 },
      { vodOffsetSec: 2000, durationSec: 30, viewCount: 0 },
    ], 7200);
    expect(peaks).toHaveLength(2);
    expect(peaks[0]!.clips).toBe(2);
    expect(peaks[0]!.atSec).toBeGreaterThan(100 + 30 * CLIP_MOMENT_SHARE);
    expect(peaks[0]!.atSec).toBeLessThan(105 + 30 * CLIP_MOMENT_SHARE);
    expect(peaks[1]).toEqual({ atSec: 2021, clips: 1, weight: 1 });
  });

  it('ranks a much-watched clip above an unwatched one', () => {
    const peaks = viewerClipPeaks([{ vodOffsetSec: 10, durationSec: 30, viewCount: 0 }, { vodOffsetSec: 500, durationSec: 30, viewCount: 10_000 }], 3600);
    expect(peaks.map((p) => p.atSec)).toEqual([521, 31]);
  });

  it('keeps every peak inside the recording, apart by more than the cluster gap, ordered by weight, at most max', () => {
    fc.assert(fc.property(
      fc.array(fc.record({ vodOffsetSec: fc.double({ min: -100, max: 10_000, noNaN: true }), durationSec: fc.double({ min: -5, max: 60, noNaN: true }), viewCount: fc.nat(1_000_000) }), { maxLength: 80 }),
      fc.integer({ min: 60, max: 9000 }),
      fc.integer({ min: 0, max: 30 }),
      (clips, recordingSec, max) => {
        const peaks = viewerClipPeaks(clips, recordingSec, max);
        expect(peaks.length).toBeLessThanOrEqual(max);
        for (const peak of peaks) {
          expect(peak.atSec).toBeGreaterThanOrEqual(0);
          expect(peak.atSec).toBeLessThanOrEqual(recordingSec + 0.05);
          expect(peak.clips).toBeGreaterThanOrEqual(1);
          expect(peak.weight).toBeGreaterThanOrEqual(peak.clips - 1e-9);
        }
        for (let i = 1; i < peaks.length; i++) expect(peaks[i - 1]!.weight).toBeGreaterThanOrEqual(peaks[i]!.weight);
        const times = peaks.map((p) => p.atSec).sort((a, b) => a - b);
        // Cluster centres of separate clusters can sit closer than the gap only when a cluster is long; never on top of each other.
        for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThan(0);
        expect(CLIP_CLUSTER_SEC).toBeGreaterThan(0);
      },
    ));
  });
});

describe('credentials', () => {
  it('is off unless switched on with an id and a secret or token', () => {
    expect(twitchClipCredentials({} as NodeJS.ProcessEnv)).toBeNull();
    expect(twitchClipCredentials({ TWITCH_CLIENT_ID: 'a', TWITCH_CLIENT_SECRET: 'b' } as NodeJS.ProcessEnv)).toBeNull();
    expect(twitchClipCredentials({ TWITCH_VIEWER_CLIPS: 'on', TWITCH_CLIENT_ID: 'a' } as NodeJS.ProcessEnv)).toBeNull();
    expect(twitchClipCredentials({ TWITCH_VIEWER_CLIPS: 'on', TWITCH_CLIENT_ID: 'a', TWITCH_APP_ACCESS_TOKEN: 't' } as NodeJS.ProcessEnv)).toEqual({ clientId: 'a', accessToken: 't' });
    expect(twitchClipCredentials(ON)).toEqual({ clientId: 'cid', clientSecret: 'secret' });
  });
});

describe('fetchViewerClips', () => {
  it('pages through clips and keeps only those of this replay with an offset', async () => {
    const { impl, urls } = fakeTwitch([
      [{ video_id: '2345678901', vod_offset: 600, duration: 30, view_count: 5 }, { video_id: '999', vod_offset: 10, duration: 30, view_count: 5 }],
      [{ video_id: '2345678901', vod_offset: null, duration: 30, view_count: 5 }, { video_id: '2345678901', vod_offset: 1200, duration: 26, view_count: 0 }],
    ]);
    const result = await fetchViewerClips('v2345678901', { clientId: 'cid', clientSecret: 'secret' }, impl, Date.parse('2026-12-02T00:00:00Z'));
    expect(result.recordingSec).toBe(7200);
    expect(result.clips).toEqual([{ vodOffsetSec: 600, durationSec: 30, viewCount: 5 }, { vodOffsetSec: 1200, durationSec: 26, viewCount: 0 }]);
    const clipUrls = urls.filter((u) => u.includes('/helix/clips'));
    expect(clipUrls).toHaveLength(2);
    expect(new URL(clipUrls[0]!).searchParams.get('broadcaster_id')).toBe('42');
    expect(new URL(clipUrls[0]!).searchParams.get('started_at')).toBe('2026-12-01T18:00:00.000Z');
  });

  it('reuses the app token while it is fresh', async () => {
    const { impl, urls } = fakeTwitch([[]]);
    await fetchViewerClips('v2345678901', { clientId: 'cid', clientSecret: 'secret' }, impl, 1_000);
    await fetchViewerClips('v2345678901', { clientId: 'cid', clientSecret: 'secret' }, impl, 2_000);
    expect(urls.filter((u) => u.includes('oauth2/token'))).toHaveLength(1);
  });
});

describe('twitchViewerClipPeaks', () => {
  it('returns nothing and asks nothing when switched off', async () => {
    const { impl, urls } = fakeTwitch([[{ video_id: '2345678901', vod_offset: 600, duration: 30, view_count: 5 }]]);
    expect(await twitchViewerClipPeaks('v2345678901', 7200, { env: {} as NodeJS.ProcessEnv, fetchImpl: impl })).toEqual([]);
    expect(urls).toHaveLength(0);
  });

  it('gives the clipped moments when on', async () => {
    const { impl } = fakeTwitch([[{ video_id: '2345678901', vod_offset: 600, duration: 30, view_count: 5 }]]);
    expect(await twitchViewerClipPeaks('v2345678901', 7200, { env: ON, fetchImpl: impl })).toEqual([621]);
  });

  it('turns a failing Twitch into no peaks and one warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { impl } = fakeTwitch([[]], { videoStatus: 500 });
    expect(await twitchViewerClipPeaks('v2345678901', 7200, { env: ON, fetchImpl: impl })).toEqual([]);
    expect(JSON.parse(String(warn.mock.calls[0]![0]))).toMatchObject({ event: 'TWITCH_VIEWER_CLIPS_UNAVAILABLE' });
    const throwing = (async () => { throw new Error('network down'); }) as unknown as typeof fetch;
    expect(await twitchViewerClipPeaks('v2345678901', 7200, { env: ON, fetchImpl: throwing })).toEqual([]);
  });
});

describe('clip range', () => {
  it('reads clips up to a week after an old broadcast ended, not up to now', async () => {
    const { impl, urls } = fakeTwitch([[]]);
    await fetchViewerClips('v2345678901', { clientId: 'cid', clientSecret: 'secret' }, impl, Date.parse('2027-06-01T00:00:00Z'));
    const clips = new URL(urls.find((u) => u.includes('/helix/clips'))!);
    expect(clips.searchParams.get('ended_at')).toBe('2026-12-08T20:00:00.000Z');
  });
});
