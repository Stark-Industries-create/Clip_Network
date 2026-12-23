'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { BarChart3, Download, Film, RefreshCw, Send, SlidersHorizontal } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { AccountList, PostingTimes, type AccountRow } from '@/components/analytics/AnalyticsVisuals';
import { FilterDialog, type FilterOptions, type Filters } from '@/components/analytics/FilterDialog';
import { MetricChart } from '@/components/analytics/MetricChart';
import { RecentPosts, type RecentPost } from '@/components/analytics/RecentPosts';
import { TopClips, type PostRow } from '@/components/analytics/TopClips';
import { Alert, LoadError } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { PageStack, Section } from '@/components/ui/section';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useAuth } from '@/components/providers/AuthProvider';
import { workspaceHeader } from '@/lib/active-workspace';
import { RANGES, rangeDates, rangeOf, type DayPoint, type Metric, type RangeId } from '@/lib/analytics-range';
import { friendlyError } from '@/lib/humanize';
import { API_BASE, apiRequest } from '@/lib/saas-types';

interface AnalyticsPayload {
  disclaimer: string;
  filterOptions: FilterOptions;
  totals: {
    totalPosts: number; publishedCount: number; postsWithPlatformNumbers: number; samplePostsCount: number; waitingForNumbersCount: number;
    /** Missing from older API builds. */
    privateCount?: number;
    totalViews: number | null; totalLikes: number | null; totalComments: number | null; totalShares: number | null;
    /** Missing from older API builds. */
    avgViewPct?: number | null; avgHookHoldPct?: number | null;
  };
  timeSeries: DayPoint[];
  /** Missing from older API builds. */
  accountBreakdown?: AccountRow[];
  postTimes?: { publishedAt: string; views: number }[];
  recentPosts?: RecentPost[];
  topPosts: PostRow[];
}

const ALL_TIME: Filters = { from: '', to: '', platform: '', campaignId: '', creatorId: '', accountId: '' };
const startFilters = (): Filters => ({ ...ALL_TIME, ...rangeDates('28') });

function queryString(filters: Filters) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  const text = params.toString();
  return text ? `?${text}` : '';
}

/** How posted clips perform, in the order people ask: how much, when, which clips, where. */
export default function AnalyticsPage() {
  const { token, notify } = useAuth();
  const [data, setData] = useState<AnalyticsPayload | null>(null);
  const [applied, setApplied] = useState<Filters>(startFilters);
  const [metric, setMetric] = useState<Metric>('views');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [loadError, setLoadError] = useState('');

  // Only the newest answer counts, and a refresh uses the filters chosen last: the numbers read on opening must not
  // put the first page back over a filter someone applied meanwhile.
  const asked = useRef(0);
  const wanted = useRef<Filters>(applied);
  const load = useCallback(async (filters: Filters): Promise<AnalyticsPayload | null> => {
    if (!token) return null;
    const turn = ++asked.current;
    const before = wanted.current;
    wanted.current = filters;
    setLoading(true);
    const res = await apiRequest<AnalyticsPayload>(`/api/v1/analytics${queryString(filters)}`, { token });
    if (turn !== asked.current) return null;
    setLoading(false);
    if (res.ok && res.json.data) {
      setData(res.json.data);
      setApplied(filters);
      setLoadError('');
      return res.json.data;
    }
    wanted.current = before;
    setLoadError(typeof res.json.error === 'string' ? res.json.error : 'Could not load analytics. Try again.');
    return null;
  }, [token]);

  // Opening the page shows stored numbers at once, then refreshes posts not checked in the last six hours (the server
  // reuses anything newer) and reloads. With nothing in the first range, it opens on everything instead.
  useEffect(() => {
    if (!token) return;
    let active = true;
    void (async () => {
      const first = await load(startFilters());
      if (active && first && first.totals.totalPosts === 0) await load(ALL_TIME);
      const res = await apiRequest('/api/v1/analytics/sync-metrics', { method: 'POST', token });
      if (active && res.ok) await load(wanted.current);
    })().catch(() => undefined);
    return () => { active = false; };
  }, [load, token]);

  async function updateNumbers() {
    if (!token || updating) return;
    setUpdating(true);
    const res = await apiRequest<{ syncedCount: number }>('/api/v1/analytics/sync-metrics', { method: 'POST', token });
    if (res.ok && res.json.data) {
      await load(wanted.current);
      notify(`Updated numbers for ${res.json.data.syncedCount} ${res.json.data.syncedCount === 1 ? 'clip' : 'clips'}.`, 'success');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not update the numbers. Try again.', 'error');
    }
    setUpdating(false);
  }

  async function downloadCsv() {
    if (!token || downloading) return;
    setDownloading(true);
    try {
      const res = await fetch(`${API_BASE}/api/v1/analytics/export${queryString(applied)}`, { credentials: 'include', headers: workspaceHeader() });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: unknown };
        throw new Error(typeof json.error === 'string' ? json.error : 'Could not download the numbers. Try again.');
      }
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'clip-network-analytics.csv';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      notify(friendlyError(error instanceof Error ? error.message : '', 'Could not download the numbers. Try again.'), 'error');
    } finally {
      setDownloading(false);
    }
  }

  const range = rangeOf(applied.from, applied.to);
  const picked = [applied.platform, applied.accountId, applied.creatorId, applied.campaignId, range ? '' : 'dates'].filter(Boolean).length;
  const everything = !picked && range === 'all';
  // Nothing has been posted at all: the page's job is to get the first clip out.
  const noPosts = everything && data?.totals.totalPosts === 0;

  const chartEmpty = !data || data.timeSeries.length > 0 ? undefined : data.totals.waitingForNumbersCount > 0 ? (
    <EmptyState compact className="border-0" icon={BarChart3} title="Numbers are on their way"
      description="Platforms usually report views within a day of posting." />
  ) : (
    <EmptyState compact className="border-0" icon={BarChart3} title="No posts with numbers here"
      description={everything ? 'Views appear once a clip is posted to a connected account.' : 'Try a longer time or fewer filters.'}
      action={everything ? undefined : { label: 'Show all time', onClick: () => void load(ALL_TIME) }} />
  );

  return (
    <AppShell title="Analytics" actions={!data || noPosts ? undefined : (
      <div className="flex items-center gap-1">
        <Button size="sm" variant="ghost" disabled={downloading} onClick={() => void downloadCsv()}>
          <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Export
        </Button>
        <Button size="sm" variant="ghost" disabled={updating} onClick={() => void updateNumbers()}>
          <RefreshCw className={`mr-1.5 h-3.5 w-3.5 motion-reduce:animate-none ${updating ? 'animate-spin' : ''}`} aria-hidden /> Update
        </Button>
      </div>
    )}>
      <PageStack>
        {loadError && <LoadError message={loadError} onRetry={() => void load(wanted.current)} />}
        {!data ? !loadError && (
          <SkeletonRegion label="Loading analytics" className="space-y-6">
            <Skeleton className="h-10 w-80 max-w-full" />
            <Skeleton className="h-[26rem] w-full rounded-xl" />
            <Skeleton className="h-64 w-full rounded-xl" />
          </SkeletonRegion>
        ) : noPosts ? (
          <EmptyState icon={Send} title="No posted clips yet" description="Views, likes and your best clips show here after the first post."
            action={{ label: 'Find a clip to post', href: '/clips?status=ready', icon: Film }} />
        ) : (
          <>
            {!!data.totals.privateCount && (
              <Alert variant="warning" action={<Button asChild size="sm" variant="outline"><Link href="/social-accounts">Open Accounts</Link></Button>}>
                {data.totals.privateCount === 1 ? '1 post is private on YouTube, so nobody can watch it.' : `${data.totals.privateCount} posts are private on YouTube, so nobody can watch them.`}
                {' '}Make {data.totals.privateCount === 1 ? 'it' : 'them'} public in YouTube Studio.
              </Alert>
            )}
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <ToggleGroup variant="segmented" aria-label="Time" value={range ?? ''}
                  onValueChange={(id) => void load({ ...applied, ...rangeDates(id as RangeId) })}>
                  {RANGES.map((option) => <ToggleGroupItem key={option.id} value={option.id}>{option.label}</ToggleGroupItem>)}
                </ToggleGroup>
                <Button size="sm" variant={picked ? 'secondary' : 'outline'} onClick={() => setFiltersOpen(true)}>
                  <SlidersHorizontal className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Filters{picked ? ` (${picked})` : ''}
                </Button>
              </div>
              <div aria-busy={loading} className={`grid grid-cols-1 gap-4 transition-opacity motion-reduce:transition-none ${data.recentPosts?.length ? 'xl:grid-cols-[minmax(0,1fr)_20rem]' : ''} ${loading ? 'opacity-60' : ''}`}>
                <MetricChart metric={metric} onMetric={setMetric} days={data.timeSeries} from={applied.from} to={applied.to} empty={chartEmpty}
                  totals={{ views: data.totals.totalViews, likes: data.totals.totalLikes, comments: data.totals.totalComments, shares: data.totals.totalShares }} />
                {!!data.recentPosts?.length && <RecentPosts posts={data.recentPosts} watchedPct={data.totals.avgViewPct ?? null} holdPct={data.totals.avgHookHoldPct ?? null} />}
              </div>
              <p className="text-xs text-muted-foreground" title={data.disclaimer}>
                Numbers from {data.totals.postsWithPlatformNumbers} of {data.totals.publishedCount} {data.totals.publishedCount === 1 ? 'post' : 'posts'}, as the platforms report them.
                {data.totals.waitingForNumbersCount > 0 && ` ${data.totals.waitingForNumbersCount} still waiting.`}
                {data.totals.samplePostsCount > 0 && ` ${data.totals.samplePostsCount} test ${data.totals.samplePostsCount === 1 ? 'post is' : 'posts are'} not counted.`}
              </p>
            </div>

            {data.topPosts.length > 0 && (
              <Section id="top-clips" title="Top clips"><TopClips posts={data.topPosts} /></Section>
            )}

            {data.timeSeries.length > 0 && (
              <div className="grid grid-cols-1 gap-x-8 gap-y-10 lg:grid-cols-2">
                <Section id="accounts" title="Accounts"><AccountList accounts={data.accountBreakdown ?? []} /></Section>
                <Section id="posting-times" title="Best time to post"><PostingTimes times={data.postTimes ?? []} /></Section>
              </div>
            )}
          </>
        )}
      </PageStack>
      {data && <FilterDialog open={filtersOpen} onClose={() => setFiltersOpen(false)} value={applied} options={data.filterOptions} onApply={(next) => void load(next)} />}
    </AppShell>
  );
}
