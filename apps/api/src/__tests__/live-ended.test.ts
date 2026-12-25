import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { endFinishedBroadcasts } from '../engines/editing/channel-monitor.js';
import { liveStateOf } from '../engines/editing/youtube-source.js';
import type { ParsedFeedVideo } from '../integrations/scheduler.js';

function fakePrisma(stored: { id: string; videoUrl: string; detectionStatus: string }[]) {
  const findMany = vi.fn(async (_args: unknown) => stored);
  const updateMany = vi.fn(async (_args: unknown) => ({ count: 1 }));
  return { prisma: { channelVideo: { findMany, updateMany } } as unknown as PrismaClient, findMany, updateMany };
}

const live = (id: string) => ({ externalVideoId: id, streamStatus: 'LIVE' }) as unknown as ParsedFeedVideo;

describe('broadcasts that ended', () => {
  it('reads yt-dlp live states', () => {
    expect(liveStateOf('is_live')).toBe('LIVE');
    expect(liveStateOf('post_live')).toBe('FINALIZING');
    expect(liveStateOf('was_live')).toBe('ENDED');
    expect(liveStateOf('NA')).toBeNull();
  });

  it('ends a Twitch broadcast the listing no longer shows as live', async () => {
    const { prisma, findMany, updateMany } = fakePrisma([{ id: 'v1', videoUrl: 'https://twitch.tv/x', detectionStatus: 'LIVE' }]);
    expect(await endFinishedBroadcasts(prisma, { id: 'c', platform: 'TWITCH' }, [live('now')])).toBe(1);
    expect(findMany.mock.calls[0]![0]).toMatchObject({ where: { creatorId: 'c', externalVideoId: { notIn: ['now'] } } });
    expect(updateMany.mock.calls[0]![0]).toMatchObject({ where: { id: 'v1', detectionStatus: 'LIVE' }, data: { detectionStatus: 'DETECTED', kind: 'STREAM', readyAt: expect.any(Date) } });
  });

  it('ends a YouTube broadcast only when YouTube says it is over', async () => {
    const stored = [{ id: 'a', videoUrl: 'u-a', detectionStatus: 'LIVE' }, { id: 'b', videoUrl: 'u-b', detectionStatus: 'LIVE' },
      { id: 'c', videoUrl: 'u-c', detectionStatus: 'FINALIZING' }];
    const { prisma, updateMany } = fakePrisma(stored);
    const states: Record<string, 'LIVE' | 'ENDED' | null> = { 'u-a': 'ENDED', 'u-b': 'LIVE', 'u-c': null };
    expect(await endFinishedBroadcasts(prisma, { id: 'c', platform: 'YOUTUBE' }, [], async (url) => states[url] ?? null)).toBe(1);
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany.mock.calls[0]![0]).toMatchObject({ where: { id: 'a' } });
  });

  it('leaves YouTube broadcasts alone without a way to check', async () => {
    const { prisma, findMany } = fakePrisma([{ id: 'a', videoUrl: 'u', detectionStatus: 'LIVE' }]);
    expect(await endFinishedBroadcasts(prisma, { id: 'c', platform: 'YOUTUBE' }, [])).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });
});
