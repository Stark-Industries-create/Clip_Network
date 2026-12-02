'use client';

import { SetupChecklist } from '@/components/SetupChecklist';
import { HeroPasteBar } from '@/components/HeroPasteBar';
import { DemoProjects } from '@/components/DemoProjects';
import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Scissors } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { usePolling } from '@/lib/use-polling';
import { apiRequest, describeChannelScan, type ChannelScanResult, type ClipJob, type PublishPost } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { PipelineList } from '@/components/PipelineStatus';
import { TopClipCard } from '@/components/TopClipCard';
import { Skeleton, SkeletonLines, SkeletonRegion, SkeletonTiles } from '@/components/ui/skeleton';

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

/** Where a recording is, in the words the Livestreams page uses. */
const RECORDING_STATE: Record<string, string> = {
  LIVE: 'Live now', FINALIZING: 'Just ended', DETECTED: 'Waiting', PROCESSING: 'Making clips', CLIPPED: 'Clips ready', SKIPPED: 'Not clipped',
};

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
      typeof res.json.error === 'string' ? res.json.error : 'Check the recording connection and retry.'
    ), res.ok ? 'success' : 'error');
    await load();
  }

  async function retryChannel(creatorId: string) {
    if (!token) return;
    const res = await apiRequest<ChannelScanResult>('/api/v1/monitor/scan', { method: 'POST', token, body: { creatorId } });
    notify(res.ok && res.json.data ? describeChannelScan(res.json.data) : 'Could not check this channel.', res.ok ? 'success' : 'error');
    await load();
  }

  // Samples stay up while the first real replay is still being clipped; gone once a clip is ready.
  const showDemos = clipsLoaded && !clips.some((c) => c.executionStatus === 'COMPLETED');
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
      <div className="space-y-10 sm:space-y-12">
        {/* The stage: one link in, clips out. Everything else waits further down. */}
        <HeroPasteBar onAdded={() => void load()} onTrySample={showDemos && demoCount > 0 ? showSamples : undefined} />
        {showDemos && <DemoProjects onLoaded={setDemoCount} />}

        {/* The calmer half: progress, numbers and recent recordings for the workspace. */}
        <section aria-labelledby="workspace-overview-title" className="space-y-6 border-t border-border pt-8 sm:pt-10">
        <h2 id="workspace-overview-title" className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
          Your workspace
        </h2>
        <TopClipCard />
        {/* Wait for the clip counts, so a step never shows as not done just because the list is still loading. */}
        {loaded && (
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
        {/* Primary KPI Row */}
        {!loaded ? <SkeletonRegion label="Loading your numbers"><SkeletonTiles /></SkeletonRegion> : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              label: 'Recordings found',
              value: analytics?.totals.detectedVideosCount ?? 0,
              sub: 'On your creators\' channels',
            },
            {
              label: 'Clips made',
              value: analytics?.totals.totalClips ?? clips.length,
              sub: `${analytics?.totals.pendingCount ?? 0} waiting for approval`,
            },
            {
              label: 'Posts published',
              value: analytics?.totals.publishedCount ?? 0,
              sub: `${posts.length} scheduled posts`,
            },
            {
              label: 'Views',
              // Only numbers read from the platforms count; a dash until there are some.
              value: analytics?.totals.totalViews == null ? '—' : analytics.totals.totalViews.toLocaleString(),
              sub: analytics?.totals.totalViews == null ? 'Shown once posts have platform numbers' : 'From platform numbers',
            },
          ].map((k) => (
            // Line heights match SkeletonTiles exactly, so the tiles do not jump when the numbers arrive.
            <div key={k.label} className="rounded-xl border border-border bg-card/60 p-5">
              <div className="truncate text-xs leading-4 text-muted-foreground">{k.label}</div>
              <div className="mt-2 font-display text-2xl font-semibold leading-7 tabular-nums">{k.value}</div>
              <div className="mt-2 truncate text-[11px] leading-4 text-muted-foreground">{k.sub}</div>
            </div>
          ))}
        </div>
        )}

        {/* Recharts Post Performance + Actionable Insights */}
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7 rounded-xl border border-border bg-card/60 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-sm font-semibold">Views and engagement</h2>
                <div className="text-[11px] text-muted-foreground">
                  {!loaded ? <Skeleton className="mt-1 h-3 w-28" />
                    : analytics?.scope === 'LIVE_PLATFORM_METRICS' ? 'Live platform data'
                    : analytics?.scope === 'MIXED_TELEMETRY' ? 'Live platform data (test posts left out)'
                      : 'No platform data yet'}
                </div>
              </div>
              <Link href="/analytics" className="text-xs text-primary hover:underline flex items-center gap-1">
                Full insights <ArrowRight className="h-3 w-3" />
              </Link>
            </div>
            <div className="h-56 w-full">
              {!loaded ? (
                <SkeletonRegion label="Loading views" className="h-full">
                  <Skeleton className="h-full w-full rounded" />
                </SkeletonRegion>
              ) : (analytics?.timeSeries ?? []).length === 0 ? (
                <div className="h-full flex items-center justify-center text-xs text-muted-foreground border border-dashed border-border rounded">
                  Views appear here once your clips are posted and the platforms report numbers.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={analytics?.timeSeries ?? []}>
                    <defs>
                      <linearGradient id="dashViewsGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.35} />
                        <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                    <XAxis dataKey="label" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} />
                    <YAxis tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: 'hsl(var(--card))',
                        borderColor: 'hsl(var(--border))',
                        fontSize: '12px',
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="views"
                      stroke="hsl(var(--primary))"
                      strokeWidth={2}
                      fillOpacity={1}
                      fill="url(#dashViewsGrad)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          <div className="lg:col-span-5 rounded-xl border border-border bg-card/60 p-5 space-y-3">
            <h2 className="font-display text-sm font-semibold">What is working</h2>
            {!loaded ? (
              <SkeletonRegion label="Loading insights" className="space-y-2.5">
                {[0, 1].map((i) => (
                  <div key={i} className="rounded-md border border-border bg-background/60 p-3">
                    <Skeleton className="mb-2 h-3 w-16" />
                    <SkeletonLines lines={2} />
                  </div>
                ))}
              </SkeletonRegion>
            ) : (analytics?.insights ?? []).length === 0 ? (
              // Nothing to compare yet: say what shows up here and point at the step that produces it.
              <div className="flex flex-col items-start gap-3 rounded-md border border-dashed border-border p-4">
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Once your clips are posted, this shows which kinds of moments, lengths and posting times get the most views.
                </p>
                <Button size="sm" variant="outline" asChild>
                  <Link href="/replays/new">
                    <Scissors className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Clip a recording
                  </Link>
                </Button>
              </div>
            ) : (
              <div className="space-y-2.5">
                {(analytics?.insights ?? []).map((ins) => (
                  <div key={ins.title} className="rounded-md border border-border bg-background/60 p-3 space-y-1">
                    <div className="text-[11px] text-primary">{humanize(ins.category)}</div>
                    <div className="text-xs font-semibold">{ins.title}</div>
                    <p className="text-[11px] text-muted-foreground leading-relaxed">{ins.detail}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Detected Channel Uploads Feed + Quick Actions */}
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-12 rounded-xl border border-border bg-card/60 overflow-hidden">
            <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
              <h2 className="font-display text-sm font-semibold">Recent recordings</h2>
              <Link href="/livestreams" className="text-xs text-primary hover:underline">See all</Link>
            </div>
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
              <div className="p-8 text-center space-y-2">
                <p className="text-sm font-medium">No recordings yet</p>
                <p className="text-xs text-muted-foreground">
                  Paste a channel in the box above. Its newest broadcast shows here, and clips are made from it automatically.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-border">
                {videos.slice(0, 6).map((v) => (
                  <div key={v.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs">
                    <div className="min-w-0">
                      <div className="font-medium truncate">{v.title}</div>
                      <div className="text-[11px] text-muted-foreground">
                        {v.creator?.displayName} · {humanize(v.creator?.platform)} · found {new Date(v.detectedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={v.detectionStatus === 'CLIPPED' ? 'success' : 'outline'}>
                        {RECORDING_STATE[v.detectionStatus] ?? humanize(v.detectionStatus)}
                      </Badge>
                      {v.automationError && (<>
                        <span role="status">{v.automationError}</span>
                        <Button size="sm" variant="outline" onClick={() => void retryRecording(v.id)}>Retry recording</Button>
                      </>)}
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
                ))}
              </div>
            )}
          </div>

        </div>
        </section>
      </div>
    </AppShell>
  );
}
