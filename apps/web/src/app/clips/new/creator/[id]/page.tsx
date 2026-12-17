'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, Radio } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { PlatformIcon, ProfilePhoto, Thumbnail } from '@/components/ui/profile-photo';
import { friendlyError } from '@/lib/humanize';
import { recordingHref } from '@/lib/recording-link';
import { isPlannedWait } from '@/components/PipelineStatus';
import { usePolling } from '@/lib/use-polling';
import { cn } from '@/lib/utils';
import { PageStack, Section } from '@/components/ui/section';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';
import { apiRequest, describeChannelScan, type ChannelScanResult, type Creator } from '@/lib/saas-types';

type VideoKind = 'VIDEO' | 'STREAM' | 'SHORT' | 'LIVE';

type DetectedVideo = {
  id: string; title: string; thumbnailUrl: string | null; detectionStatus: string; publishedAt: string; kind: VideoKind;
  durationSec: number; analysisProgress: number | null; analysisStartedAt: string | null; momentsCount: number;
  automationError: string | null; planHold: string | null; requestedAt?: string | null; clips: { id: string; executionStatus: string }[];
};

const ACTIVE = ['DETECTED', 'PROCESSING', 'LIVE', 'FINALIZING'];
const TABS: { kind: VideoKind; label: string; empty: string }[] = [
  { kind: 'VIDEO', label: 'Long videos', empty: 'No long videos on this channel yet.' },
  { kind: 'STREAM', label: 'Streams', empty: 'No finished streams yet. New ones appear here when a broadcast ends.' },
  { kind: 'SHORT', label: 'Shorts', empty: 'No Shorts on this channel.' },
  { kind: 'LIVE', label: 'Live now', empty: 'Nothing is live right now.' },
];

function clock(totalSec: number) {
  const s = Math.max(0, Math.round(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
}

type Tone = 'live' | 'working' | 'ready' | 'idle' | 'held';

/** Where a video is between "found on the channel" and "clips made", in a few words. */
function videoState(video: DetectedVideo, creatorPaused: boolean): { label: string; tone: Tone } {
  const rendered = video.clips.filter((clip) => clip.executionStatus === 'COMPLETED').length;
  if (video.detectionStatus === 'LIVE' || video.detectionStatus === 'FINALIZING') return { label: 'On air', tone: 'live' };
  if (video.detectionStatus === 'DETECTED') {
    if (video.planHold) return { label: 'Held by plan', tone: 'held' };
    // A first pass already found moments that can be clipped while the rest of the video is checked.
    if (video.momentsCount) return { label: `${video.momentsCount} ${video.momentsCount === 1 ? 'moment' : 'moments'} · more coming`, tone: 'ready' };
    // Waiting on YouTube (captions not out yet, or the broadcast still processing): not a moment search yet.
    if (isPlannedWait({ stage: 'RETRYING', detail: video.automationError })) {
      return { label: /caption/i.test(video.automationError ?? '') ? 'Waiting for captions' : 'Waiting on YouTube', tone: 'working' };
    }
    // Nothing runs until someone asks for it: its page has "Find moments".
    if (creatorPaused && !video.requestedAt && !video.analysisStartedAt) return { label: 'Not started', tone: 'idle' };
    const progress = video.analysisProgress ?? 0;
    return video.analysisStartedAt
      ? { label: progress > 0.01 ? `Finding moments ${Math.round(progress * 100)}%` : 'Finding moments', tone: 'working' }
      : { label: 'Queued', tone: 'working' };
  }
  if (video.momentsCount) return { label: `${video.momentsCount} ${video.momentsCount === 1 ? 'moment' : 'moments'}`, tone: 'ready' };
  if (video.detectionStatus === 'PROCESSING' && rendered < video.clips.length) return { label: 'Making clips', tone: 'working' };
  if (video.clips.length) return { label: `${rendered} ${rendered === 1 ? 'clip' : 'clips'}`, tone: 'idle' };
  if (video.planHold) return { label: 'Held by plan', tone: 'held' };
  return { label: video.detectionStatus === 'SKIPPED' ? 'Not analysed' : 'No moments', tone: 'idle' };
}

const TONE: Record<Tone, string> = {
  live: 'bg-destructive text-destructive-foreground',
  ready: 'bg-white text-black',
  working: 'bg-black/75 text-white',
  idle: 'bg-black/60 text-white/80',
  held: 'bg-black/75 text-amber-300',
};

/**
 * One channel's videos, split the way the channel itself splits them: long videos, finished streams, Shorts and
 * what is live now. A video shows where it is: queued, being scanned, how many moments were found, or its clips.
 */
export default function CreatorVideosPage() {
  const { id } = useParams<{ id: string }>();
  const { token, notify } = useAuth();
  const [creator, setCreator] = useState<Creator | null>(null);
  const [videos, setVideos] = useState<DetectedVideo[] | null>(null);
  const [counts, setCounts] = useState<Partial<Record<VideoKind, number>>>({});
  const [tab, setTab] = useState<VideoKind | null>(null);
  const [scanning, setScanning] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  const loadVideos = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<DetectedVideo[]>(`/api/v1/monitor/videos?creatorId=${encodeURIComponent(id)}`, { token });
    if (res.ok && res.json.data) {
      setVideos(res.json.data);
      setCounts((res.json.meta?.['kindCounts'] ?? {}) as Partial<Record<VideoKind, number>>);
      setLoadFailed(false);
    } else {
      setLoadFailed(true);
    }
  }, [id, token]);

  useEffect(() => {
    if (!token) return;
    void apiRequest<Creator>(`/api/v1/creators/${id}`, { token }).then((res) => { if (res.ok && res.json.data) setCreator(res.json.data); });
    void loadVideos();
  }, [id, loadVideos, token]);

  // A channel added a moment ago has no videos until its first check: keep looking until they arrive.
  usePolling(loadVideos, 8000, videos !== null && (videos.length === 0 || videos.some((v) => ACTIVE.includes(v.detectionStatus))));

  // Open on the first tab that has videos (long videos first); the person's own choice sticks.
  const shownTab = tab ?? TABS.find((t) => (counts[t.kind] ?? 0) > 0)?.kind ?? 'VIDEO';
  const visibleTabs = TABS.filter((t) => t.kind !== 'LIVE' || (counts.LIVE ?? 0) > 0 || shownTab === 'LIVE');
  // Videos with moments to pick come first: they are what the page is opened for. The rest keep their order.
  const shown = useMemo(() => (videos ?? []).filter((v) => (v.kind ?? 'VIDEO') === shownTab)
    .sort((a, b) => Number(b.momentsCount > 0) - Number(a.momentsCount > 0)), [videos, shownTab]);
  const current = TABS.find((t) => t.kind === shownTab)!;

  async function scan() {
    if (!token) return;
    setScanning(true);
    const res = await apiRequest<ChannelScanResult>('/api/v1/monitor/scan', { method: 'POST', token, body: { creatorId: id } });
    setScanning(false);
    if (res.ok && res.json.data) notify(describeChannelScan(res.json.data), res.json.data.creatorsScanned ? 'success' : 'error');
    else notify('Could not check the channel. Try again.', 'error');
    await loadVideos();
  }

  return (
    <AppShell
      title={creator?.displayName ?? 'Channel'}
      subtitle="Pick a video to see its best moments."
      actions={
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" asChild><Link href="/clips/new"><ArrowLeft className="mr-1.5 h-3.5 w-3.5" /> All channels</Link></Button>
          <Button size="sm" variant="outline" disabled={scanning} onClick={() => void scan()}>
            <Radio className="mr-1.5 h-3.5 w-3.5" /> {scanning ? 'Checking…' : 'Check for new videos'}
          </Button>
        </div>
      }
    >
      <PageStack>
      {creator && (
        <div className="flex items-center gap-4">
          <ProfilePhoto src={creator.avatarUrl} name={creator.displayName} size={48} />
          <div className="min-w-0">
            <div className="font-display text-base font-semibold">{creator.displayName}</div>
            <a href={creator.channelUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-primary">
              <PlatformIcon platform={creator.platform} /> @{creator.handle}
            </a>
          </div>
        </div>
      )}

      <Section
        title="Videos"
        count={videos ? videos.length : undefined}
      >
      {/* The tabs filter the grid below them, so they sit in its section, directly above it. */}
      <div role="tablist" aria-label="Kinds of video" className="flex gap-1 overflow-x-auto overflow-y-hidden">
        {visibleTabs.map((t) => {
          const selected = t.kind === shownTab;
          return (
            <button key={t.kind} type="button" role="tab" aria-selected={selected} onClick={() => setTab(t.kind)}
              className={cn('-mb-px flex shrink-0 items-center gap-2 border-b-2 px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                selected ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}>
              {t.kind === 'LIVE' && <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-primary" />}
              {t.label}
              <span className="font-mono text-xs text-muted-foreground">{counts[t.kind] ?? 0}</span>
            </button>
          );
        })}
      </div>

      {loadFailed && (
        <div role="alert" className="flex items-center gap-3 text-sm">
          <span>Could not load this channel&apos;s videos.</span>
          <Button size="sm" variant="outline" onClick={() => void loadVideos()}>Try again</Button>
        </div>
      )}
      {videos === null ? loadFailed ? null : (
        <SkeletonRegion label="Loading videos…">
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <li key={i} className="overflow-hidden rounded-md border border-border bg-card">
                <Skeleton className="aspect-video w-full rounded-none" />
                <div className="space-y-2 p-3"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-3 w-1/4" /></div>
              </li>
            ))}
          </ul>
        </SkeletonRegion>
      ) : videos.length === 0 ? (
        <div role="status" className="space-y-2 rounded-lg border border-dashed border-border p-12 text-center">
          <p className="text-sm font-medium">Reading the channel…</p>
          <p className="text-xs text-muted-foreground">Its videos, streams and Shorts appear here in a minute. This page updates by itself.</p>
        </div>
      ) : shown.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-10 text-center text-xs text-muted-foreground">{current.empty}</p>
      ) : (
        <ul role="tabpanel" aria-label={current.label}
          className={cn('grid gap-4', shownTab === 'SHORT' ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 2xl:grid-cols-7' : 'sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4')}>
          {shown.map((v) => {
            const state = videoState(v, creator?.autoMonitorEnabled === false);
            return (
              <li key={v.id}>
                <Link href={recordingHref(v)}
                  className="group block overflow-hidden rounded-md border border-border bg-card transition-colors hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <div className={cn('relative bg-muted', shownTab === 'SHORT' ? 'aspect-[9/16]' : 'aspect-video')}>
                    <Thumbnail src={v.thumbnailUrl} className="h-full w-full rounded-none" />
                    <span className={cn('absolute left-2 top-2 rounded-sm px-1.5 py-0.5 font-mono text-xs', TONE[state.tone])}>{state.label}</span>
                    {v.durationSec > 0 && v.kind !== 'LIVE' && (
                      <span className="absolute bottom-2 right-2 rounded-sm bg-black/80 px-1.5 py-0.5 font-mono text-xs text-white">{clock(v.durationSec)}</span>
                    )}
                    {state.tone === 'working' && v.analysisStartedAt && (
                      <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-black/40">
                        <span className="block h-full bg-white transition-[width] duration-700" style={{ width: `${Math.max(4, Math.round((v.analysisProgress ?? 0) * 100))}%` }} />
                      </span>
                    )}
                  </div>
                  <div className="space-y-1 p-3">
                    <h3 className="line-clamp-2 text-sm font-medium">{v.title}</h3>
                    <div className="text-xs text-muted-foreground">{new Date(v.publishedAt).toLocaleDateString()}</div>
                    {v.automationError && v.detectionStatus !== 'SKIPPED' && (
                      <div className="truncate text-xs text-destructive">{friendlyError(v.automationError, 'Could not read this video. Try again.')}</div>
                    )}
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      </Section>
      </PageStack>
    </AppShell>
  );
}
