import { beforeEach, describe, expect, it, vi } from 'vitest';

// yt-dlp is replaced: each call lists one video on the tab it was asked for.
const ytDlpCalls: string[][] = [];
vi.mock('node:child_process', () => ({
  execFile: (_file: string, args: string[], _options: unknown, callback: (error: null, result: { stdout: string; stderr: string }) => void) => {
    ytDlpCalls.push(args);
    const tab = String(args.at(-1)).split('/').at(-1);
    const id = { videos: 'vvvvvvvvvvv', streams: 'sssssssssss', shorts: 'hhhhhhhhhhh' }[tab ?? ''] ?? 'xxxxxxxxxxx';
    callback(null, { stdout: `["${id}","not_live","A ${tab}",1700000000,600]\n`, stderr: '' });
  },
}));

const { discoverYouTubeReplays, resetYouTubeScanTimes } = await import('../engines/editing/youtube-source.js');

const channel = 'https://www.youtube.com/@creator';
const cursor = 'videos=vvvvvvvvvvv,streams=sssssssssss,shorts=hhhhhhhhhhh';
const feedOf = (id: string) => async () => [{ externalVideoId: id, title: 't', videoUrl: `https://www.youtube.com/watch?v=${id}`, publishedAt: new Date() }];

describe('reading YouTube channels sparingly', () => {
  beforeEach(() => {
    ytDlpCalls.length = 0;
    resetYouTubeScanTimes();
    vi.unstubAllEnvs();
  });

  it('reads the tabs one after another on the first scan, then skips them while the feed shows nothing new', async () => {
    expect((await discoverYouTubeReplays(channel, cursor, feedOf('vvvvvvvvvvv'))).length).toBeGreaterThan(0);
    expect(ytDlpCalls.map(args => String(args.at(-1)).split('/').at(-1))).toEqual(['videos', 'streams', 'shorts']);

    ytDlpCalls.length = 0;
    expect(await discoverYouTubeReplays(channel, cursor, feedOf('vvvvvvvvvvv'))).toEqual([]);
    expect(ytDlpCalls).toHaveLength(0);
  });

  it('reads the tabs when the feed shows a new video, cannot be read, or the full-scan interval has passed', async () => {
    await discoverYouTubeReplays(channel, cursor, feedOf('vvvvvvvvvvv'));
    ytDlpCalls.length = 0;
    await discoverYouTubeReplays(channel, cursor, feedOf('nnnnnnnnnnn'));
    expect(ytDlpCalls).toHaveLength(3);

    ytDlpCalls.length = 0;
    await discoverYouTubeReplays(channel, cursor, async () => null);
    expect(ytDlpCalls).toHaveLength(3);

    ytDlpCalls.length = 0;
    vi.stubEnv('YOUTUBE_FULL_SCAN_MS', '0');
    await discoverYouTubeReplays(channel, cursor, feedOf('vvvvvvvvvvv'));
    expect(ytDlpCalls).toHaveLength(3);
  });

  it('always reads the tabs of a channel without cursors', async () => {
    await discoverYouTubeReplays(channel, null, feedOf('vvvvvvvvvvv'));
    ytDlpCalls.length = 0;
    await discoverYouTubeReplays(channel, null, feedOf('vvvvvvvvvvv'));
    expect(ytDlpCalls).toHaveLength(3);
  });
});
