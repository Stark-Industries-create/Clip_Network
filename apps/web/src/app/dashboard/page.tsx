'use client';

import { SetupChecklist } from '@/components/SetupChecklist';
import { HeroPasteBar } from '@/components/HeroPasteBar';
import { DemoProjects } from '@/components/DemoProjects';
import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Plus, Radio } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { usePolling } from '@/lib/use-polling';
import { apiRequest, describeChannelScan, type ChannelScanResult, type ClipJob, type PublishPost } from '@/lib/saas-types';
import { humanize, friendlyError } from '@/lib/humanize';
import { PipelineList, isPlannedWait } from '@/components/PipelineStatus';
import { cn } from '@/lib/utils';
import { TopClipCard } from '@/components/TopClipCard';
import { Skeleton, SkeletonRegion, SkeletonTiles } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { NeedsYou } from '@/components/home/NeedsYou';
import { PageStack, Section, StatStrip } from '@/components/ui/section';
import { OnAirWeek } from '@/components/momentum/OnAirWeek';
import { useMilestones } from '@/components/momentum/useMilestones';
import { LatestClipsWall } from '@/components/home/LatestClipsWall';

interface DetectedVideo {
  id: string;
  title: string;
  videoUrl: string;
  detectionStatus: string;
  clips?: {
    id: string;
    executionStatus: string;
    approvalStatus?: string;
    startSec: number;
    endSec?: number;
    contentType?: string;
    qualityIssue?: string | null;
    errorMessage?: string | null;
    publishPosts?: { id: string; platform: string; status: string; errorMessage?: string | null }[];
  }[];
  automationError?: string | null;
  planHold?: string | null;
  /** VIDEO, STREAM, SHORT or LIVE: Shorts are already short-form and stay off the home page. */
  kind?: string;
  clipJobId?: string | null;
  detectedAt: string;
  creator?: { id: string; displayName: string; handle: string; platform: string; sourceAccessError?: string | null };
}

interface AnalyticsOverview {
  scope: string;
  totals: {
    detectedVideosCount: number;
    totalClips: number;
    publishedCount: number;
    totalViews: number | null;
    totalLikes: number | null;
    avgCompletionRatePct: number | null;
    pendingCount: number;
    failedCount: number;
  };
  timeSeries: Array<{ label: string; views: number; likes: number }>;
  insights: Array<{ title: string; detail: string; category: string }>;
}

/**
 * The line under a recent recording and the one action that fits it. A recording held by the plan points to an upgrade;
 * one not clipped on purpose (short-form, skipped) offers "Find clips"; one still waiting on YouTube offers nothing,
 * since it continues on its own; only a real failure offers a retry.
 */
function recordingNote(video: DetectedVideo): { text: string; tone: 'muted' | 'warning' | 'error'; action: 'upgrade' | 'find' | 'retry' | null } | null {
  if (video.planHold && !video.planHold.startsWith('MORE_')) {
    return { text: friendlyError(video.automationError, 'Over this plan’s limit.'), tone: 'warning', action: 'upgrade' };
  }
  if (!video.automationError) return null;
  if (video.detectionStatus === 'SKIPPED') return { text: video.automationError, tone: 'muted', action: 'find' };
  if (isPlannedWait({ stage: 'RETRYING', detail: video.automationError })) return { text: video.automationError, tone: 'muted', action: null };
  return { text: friendlyError(video.automationError, 'Could not clip this recording.'), tone: 'error', action: 'retry' };
}

/**
 * Four states a person cares about, instead of every engine status: something waits on them (clips to review, a plan
 * limit, a failure), we are working on it, it is done, or it was left out on purpose. The detail is the line under it.
 */
type RecordingGroup = 'NEEDS_YOU' | 'WORKING' | 'READY' | 'SKIPPED';
const RECORDING_GROUPS: { key: RecordingGroup; label: string; short: string; badge: 'warning' | 'outline' | 'success' | 'secondary' }[] = [
  { key: 'NEEDS_YOU', label: 'Needs you', short: 'Needs you', badge: 'warning' },
  { key: 'WORKING', label: 'Working on it', short: 'Working', badge: 'outline' },
  { key: 'READY', label: 'Done', short: 'Ready', badge: 'success' },
  { key: 'SKIPPED', label: 'Skipped', short: 'Skipped', badge: 'secondary' },
];
const AWAITING_REVIEW = ['AWAITING_APPROVAL', 'NEEDS_REVIEW'];

function recordingGroup(video: DetectedVideo): RecordingGroup {
  const note = recordingNote(video);
  if (note?.action === 'upgrade' || note?.action === 'retry') return 'NEEDS_YOU';
  if (video.detectionStatus === 'MOMENTS_READY') return 'NEEDS_YOU';
  if (video.clips?.some((clip) => clip.executionStatus === 'COMPLETED' && AWAITING_REVIEW.includes(clip.approvalStatus ?? ''))) return 'NEEDS_YOU';
  if (['LIVE', 'FINALIZING', 'DETECTED', 'PROCESSING'].includes(video.detectionStatus)) return 'WORKING';
  if (video.detectionStatus === 'SKIPPED') return 'SKIPPED';
  return 'READY';
}

export default function DashboardPage() {
  const { token, workspace, notify } = useAuth();
  const [analytics, setAnalytics] = useState<AnalyticsOverview | null>(null);
  const [videos, setVideos] = useState<DetectedVideo[]>([]);
  const [clips, setClips] = useState<ClipJob[]>([]);
  const [posts, setPosts] = useState<PublishPost[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  // Sample projects show only once the clip list has loaded and no clip is ready yet.
  const [clipsLoaded, setClipsLoaded] = useState(false);
  // Number tiles show placeholders until the first load answers (even with an error).
  const [loaded, setLoaded] = useState(false);
  useMilestones(clipsLoaded ? clips : null);

  const load = useCallback(async () => {
    if (!token) return;
    const [aRes, vRes, cRes, pRes] = await Promise.all([
      apiRequest<AnalyticsOverview>('/api/v1/analytics', { token }),
      apiRequest<DetectedVideo[]>('/api/v1/monitor/videos', { token }),
      apiRequest<ClipJob[]>('/api/v1/clips', { token }),
      apiRequest<PublishPost[]>('/api/v1/publish-queue', { token }),
    ]);
    if (aRes.ok && aRes.json.data) setAnalytics(aRes.json.data);
    if (vRes.ok && vRes.json.data) setVideos(vRes.json.data);
    if (cRes.ok && cRes.json.data) { setClips(cRes.json.data); setClipsLoaded(true); }
    if (pRes.ok && pRes.json.data) setPosts(pRes.json.data);
    setLoadFailed([aRes, vRes, cRes, pRes].some(result => !result.ok));
    setLoaded(true);
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  // Refresh only while something is being detected, analyzed or rendered (and never in a hidden tab).
  const working = videos.some((v) => ['LIVE', 'FINALIZING', 'PROCESSING'].includes(v.detectionStatus) ||
    (v.detectionStatus === 'DETECTED' && !v.automationError)) ||
    clips.some((c) => c.executionStatus === 'QUEUED' || c.executionStatus === 'RUNNING');
  // Light refresh: only the lists that change while work runs, not the analytics rollup.
  usePolling(async () => {
    if (!token) return;
    const [vRes, cRes] = await Promise.all([
      apiRequest<DetectedVideo[]>('/api/v1/monitor/videos', { token }),
      apiRequest<ClipJob[]>('/api/v1/clips', { token }),
    ]);
    if (vRes.ok && vRes.json.data) setVideos(vRes.json.data);
    if (cRes.ok && cRes.json.data) setClips(cRes.json.data);
  }, 10_000, working);

  const [failingChannels, setFailingChannels] = useState<Array<{ id: string; displayName: string; sourceAccessError: string }>>([]);
  useEffect(() => {
    if (!token) return;
    void apiRequest<Array<{ id: string; displayName: string; sourceAccessError?: string | null }>>('/api/v1/creators', { token })
      .then((res) => {
        if (res.ok && res.json.data) {
          setFailingChannels(res.json.data.flatMap((c) => (c.sourceAccessError ? [{ id: c.id, displayName: c.displayName, sourceAccessError: c.sourceAccessError }] : [])));
        }
      }).catch(() => {});
  }, [token, videos]);

  async function retryRecording(id: string) {
    const res = await apiRequest('/api/v1/monitor/videos/' + id + '/queue', { method: 'POST', token });
    notify(res.ok ? 'Looking for clips in this recording again.' : (
      typeof res.json.error === 'string' ? res.json.error : 'Could not look for clips again. Try again in a minute.'
    ), res.ok ? 'success' : 'error');
    await load();
  }

  async function retryChannel(creatorId: string) {
    if (!token) return;
    const res = await apiRequest<ChannelScanResult>('/api/v1/monitor/scan', { method: 'POST', token, body: { creatorId } });
    notify(res.ok && res.json.data ? describeChannelScan(res.json.data) : 'Could not check this channel.', res.ok ? 'success' : 'error');
    await load();
  }

  const waitingReview = clips.filter((c) => c.executionStatus === 'COMPLETED' && AWAITING_REVIEW.includes(c.approvalStatus ?? '')).length;
  // Samples only before anything was pasted: once a real recording is in, its own progress is the thing to watch.
  const showDemos = clipsLoaded && loaded && videos.length === 0 && !clips.some((c) => c.executionStatus === 'COMPLETED');
  // Until the first clip is approved, Home shows only the path to it (paste, progress, review); numbers come after.
  const firstRun = loaded && !clips.some((c) => c.approvalStatus === 'APPROVED');
  // Shorts are already short-form: they stay on the channel page, not here.
  const recent = videos.filter((v) => v.kind !== 'SHORT').slice(0, 8);
  // How many samples the demo row found; the hero only offers "Try a sample project" when there are some.
  const [demoCount, setDemoCount] = useState(0);

  // "Try a sample project": bring the demo row into view and put keyboard focus on its first card.
  const showSamples = useCallback(() => {
    const row = document.getElementById('demo-projects');
    if (!row) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    row.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
    row.querySelector<HTMLElement>('a[href]')?.focus({ preventScroll: true });
  }, []);

  return (
    <AppShell
      title="Home"
      subtitle={`Recordings, clips and posts for ${workspace?.name ?? 'your workspace'}`}
    >
      <PageStack>
        {/* Clips waiting for an OK come first: the one step that turns made clips into posts (goal gradient). */}
        {waitingReview > 0 && (
          <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-card px-4 py-3">
            <p className="text-sm">
              <span className="font-display text-lg font-bold tabular-nums">{waitingReview}</span>{' '}
              {waitingReview === 1 ? 'clip is' : 'clips are'} ready for your OK.
            </p>
            <Button asChild>
              <Link href="/approvals">Review {waitingReview} {waitingReview === 1 ? 'clip' : 'clips'}</Link>
            </Button>
          </div>
        )}
        {/* The stage: one link in, clips out. Everything else waits further down. */}
        <HeroPasteBar quiet={waitingReview > 0} onAdded={() => void load()} onTrySample={showDemos && demoCount > 0 ? showSamples : undefined}
          aside={clipsLoaded && clips.some((c) => c.executionStatus === 'COMPLETED') ? <LatestClipsWall clips={clips} /> : undefined} />
        {showDemos && <DemoProjects onLoaded={setDemoCount} />}

        {/* The calmer half, as a control room: what needs doing on the left, the monitor rail on the right (xl+). */}
        <div className={cn('grid gap-10 xl:items-start', (!loaded || !firstRun) && 'xl:grid-cols-[minmax(0,1fr)_21rem]')}>
          <div className="min-w-0 empty:hidden xl:col-start-1">
            {loaded && <NeedsYou clips={clips} posts={posts} failingChannels={failingChannels} reviewWaiting={waitingReview} />}
          </div>
          {/* The monitor rail: progress you can feel, the numbers and the clip doing best. On narrow screens it sits
              under "Needs you", so the week stays near the top. */}
          <aside aria-label="Progress and numbers" className="min-w-0 space-y-10 empty:hidden xl:sticky xl:top-20 xl:col-start-2 xl:row-span-2 xl:row-start-1">
            {loaded && !firstRun && (
              <OnAirWeek compact clips={clips} waiting={clips.filter((c) => c.executionStatus === 'COMPLETED' && AWAITING_REVIEW.includes(c.approvalStatus ?? '')).length} />
            )}
          {/* Numbers, each a door to the page that moves it, and the clip doing best. Charts live on Analytics. */}
          {!loaded ? <SkeletonRegion label="Loading your numbers"><SkeletonTiles count={4} /></SkeletonRegion> : firstRun ? null : (
            <Section title="At a glance" action={<Link href="/analytics" className="text-xs text-muted-foreground hover:text-foreground hover:underline">Analytics</Link>}>
              <StatStrip narrow stats={[
                { label: 'Recordings', value: analytics?.totals.detectedVideosCount ?? 0, sub: 'Found on channels', href: '/sources' },
                { label: 'Clips made', value: analytics?.totals.totalClips ?? clips.length, sub: `${analytics?.totals.pendingCount ?? 0} waiting`, href: '/clips' },
                { label: 'Posts out', value: analytics?.totals.publishedCount ?? 0, sub: `${posts.length} scheduled ${posts.length === 1 ? 'post' : 'posts'}`, href: '/calendar' },
                {
                  label: 'Views',
                  // Only numbers read from the platforms count; a dash until there are some.
                  value: analytics?.totals.totalViews == null ? '—' : analytics.totals.totalViews.toLocaleString(),
                  sub: analytics?.totals.totalViews == null ? 'Once posts report' : 'See what works',
                  href: '/analytics',
                },
              ]} />
              <TopClipCard />
            </Section>
          )}
          </aside>
          <div className="min-w-0 space-y-10 xl:col-start-1">
          {/* Wait for the clip counts, so a step never shows as not done just because the list is still loading. */}
          {/* The checklist comes after the first recording: before it, the paste bar above is the only step. */}
          {loaded && !showDemos && (
            <SetupChecklist
              clipsReady={clips.filter((c) => c.executionStatus === 'COMPLETED').length}
              approved={clips.filter((c) => c.approvalStatus === 'APPROVED').length} />
          )}
          <PipelineList />
          {loadFailed && (
            <div role="alert" className="flex items-center justify-between gap-3 rounded-md border border-border bg-card p-3 text-sm">
              <span>Some dashboard data could not load.</span>
              <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
            </div>
          )}

        {/* The newest recordings, grouped by where each one is. */}
        {/* A brand-new workspace sees one task (paste a replay) and the samples; recordings appear once there is one. */}
        {!(showDemos && failingChannels.length === 0) && (
        <Section title="Recent recordings" count={loaded && recent.length ? recent.length : undefined}
          action={<Link href="/livestreams" className="text-xs text-muted-foreground hover:text-foreground hover:underline">See all</Link>}>
          <div className="overflow-hidden rounded-lg border border-border surface">
            {failingChannels.length > 0 && (
              <div role="alert" className="border-b border-border bg-destructive/10 px-5 py-3 text-xs space-y-1">
                {failingChannels.map((c) => (
                  <div key={c.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span><strong>{c.displayName}:</strong> {c.sourceAccessError}</span>
                    <Link href={`/creators/${c.id}`} className="text-primary underline">Fix channel</Link>
                  </div>
                ))}
              </div>
            )}
            {!loaded ? (
              <SkeletonRegion label="Loading recordings" className="divide-y divide-border">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="flex items-center justify-between gap-3 px-5 py-3">
                    <div className="min-w-0 flex-1 space-y-2"><Skeleton className="h-3 w-2/3" /><Skeleton className="h-3 w-1/3" /></div>
                    <Skeleton className="h-5 w-20 rounded-full" />
                  </div>
                ))}
              </SkeletonRegion>
            ) : videos.length === 0 ? (
              <EmptyState compact className="m-4" icon={Radio} title="No recordings yet"
                description="Paste a channel in the box above. Its newest broadcast shows here and is clipped automatically."
                action={{ label: 'Add a creator', href: '/creators', icon: Plus }} />
            ) : (
              <div className="divide-y divide-border">
                {RECORDING_GROUPS.map((group) => {
                  const rows = recent.filter((v) => recordingGroup(v) === group.key);
                  if (!rows.length) return null;
                  return (
                  <div key={group.key} role="group" aria-label={group.label} className="divide-y divide-border">
                    <h3 className="flex items-baseline gap-2 bg-muted/30 px-5 py-1.5 text-xs font-medium text-muted-foreground">{group.label}<span className="font-mono text-xs tabular-nums">{rows.length}</span></h3>
                {rows.map((v) => {
                  const note = recordingNote(v);
                  return (
                  <div key={v.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs">
                    <div className="min-w-0 flex-1 basis-64">
                      <div className="font-medium truncate">{v.title}</div>
                      <div className="text-xs text-muted-foreground">
                        {v.creator?.displayName} · {humanize(v.creator?.platform)} · found {new Date(v.detectedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                      </div>
                      {note && (
                        <p role="status" className={cn('mt-1 text-xs', note.tone === 'error' ? 'text-destructive' : note.tone === 'warning' ? 'text-warning' : 'text-muted-foreground')}>
                          {note.text}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={group.badge}>{group.short}</Badge>
                      {note?.action === 'upgrade' && (
                        <Button size="sm" variant="outline" asChild><Link href="/settings/billing">Upgrade</Link></Button>
                      )}
                      {(note?.action === 'find' || note?.action === 'retry') && (
                        <Button size="sm" variant="outline" onClick={() => void retryRecording(v.id)}>
                          {note.action === 'find' ? 'Find clips' : 'Try again'}
                        </Button>
                      )}
                      {v.creator?.sourceAccessError && (<>
                        <span role="status" className="text-destructive">{v.creator.sourceAccessError}</span>
                        <Button size="sm" variant="outline" onClick={() => void retryChannel(v.creator!.id)}>Retry channel</Button>
                        <Button size="sm" variant="ghost" asChild><Link href="/creators">Reconnect</Link></Button>
                      </>)}
                      {v.clips && v.clips.length > 0 && (
                        <Button size="sm" variant="ghost" asChild>
                          <Link href={`/replays/${v.id}`}>{v.clips.length} {v.clips.length === 1 ? 'clip' : 'clips'}</Link>
                        </Button>
                      )}
                      {!v.clips?.length && v.clipJobId && (
                        <Button size="sm" variant="ghost" asChild>
                          <Link href={`/clips/${v.clipJobId}`}>Review →</Link>
                        </Button>
                      )}
                    </div>
                  </div>
                  );
                })}
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        </Section>
        )}
          </div>
        </div>
      </PageStack>
    </AppShell>
  );
}
