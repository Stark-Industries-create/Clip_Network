'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, BarChart3, Download, Film, Radio, RefreshCw, Send, SlidersHorizontal, X } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AppShell } from '@/components/layout/AppShell';
import { EmptyState, type EmptyAction } from '@/components/ui/empty-state';
import { useAuth } from '@/components/providers/AuthProvider';
import { API_BASE, apiRequest, describeChannelScan, type ChannelScanResult } from '@/lib/saas-types';
import { humanize, friendlyError } from '@/lib/humanize';
import { Select } from '@/components/ui/select';
import { Skeleton, SkeletonRegion, SkeletonTiles } from '@/components/ui/skeleton';
import { PageStack, Section, StatStrip, type Stat } from '@/components/ui/section';
import { CHART_AXIS_TICK, CHART_GRID, CHART_LINE_CURSOR, CHART_TOOLTIP, compactNumber, seriesColor } from '@/lib/chart-colors';
import { workspaceHeader } from '@/lib/active-workspace';
import { AccountCards, PlatformShare, PostingTimes, type AccountRow } from '@/components/analytics/AnalyticsVisuals';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';

function describeScope(scope: string): string {
  if (scope === 'LIVE_PLATFORM_METRICS') return 'Live platform data';
  if (scope === 'MIXED_TELEMETRY') return 'Live data, test posts left out';
  if (scope === 'SANDBOX_SIMULATED_TELEMETRY') return 'No platform data yet';
  return humanize(scope);
}

type Option = { id: string; name: string };
type Source = 'PLATFORM' | 'SAMPLE' | 'WAITING';

interface AnalyticsPayload {
  scope: string;
  disclaimer: string;
  filterOptions: { creators: Option[]; accounts: Option[]; campaigns: Option[]; platforms: Option[] };
  totals: {
    totalClips: number;
    compliancePassRate: number;
    /** Clips approved, and that as a share of every clip in the filter (0 when there are none). */
    approvedCount: number;
    approvalRate: number;
    pendingCount: number;
    /** Every post in the filter (scheduled, waiting, failed and published), and the share that went out. */
    totalPosts: number;
    publishSuccessRate: number;
    publishedCount: number;
    postsWithPlatformNumbers: number;
    samplePostsCount: number;
    waitingForNumbersCount: number;
    totalViews: number | null;
    totalLikes: number | null;
    totalComments: number | null;
    totalShares: number | null;
    avgWatchTimeSec: number | null;
  };
  timeSeries: Array<{ label: string; posts: number; views: number; likes: number }>;
  platformBreakdown: Array<{ platform: string; posts: number; views: number; likes: number | null; shares: number | null }>;
  /** Missing from older API builds. */
  accountBreakdown?: AccountRow[];
  postTimes?: Array<{ publishedAt: string; views: number }>;
  topPosts: Array<{
    postId: string;
    clipId: string;
    title: string;
    platform: string;
    accountHandle: string;
    publishedAt: string | null;
    views: number | null;
    likes: number | null;
    comments: number | null;
    shares: number | null;
    /** Missing from older API builds. */
    avgViewPct?: number | null;
    skipRatePct?: number | null;
    source: Source;
    metricsError?: string | null;
  }>;
  insights: Array<{ title: string; detail: string; category: string }>;
}

interface Filters { from: string; to: string; platform: string; campaignId: string; creatorId: string; accountId: string }
const NO_FILTERS: Filters = { from: '', to: '', platform: '', campaignId: '', creatorId: '', accountId: '' };

function queryString(filters: Filters) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  const text = params.toString();
  return text ? `?${text}` : '';
}

/** A number, or a dash when the platform does not report it. */
const show = (value: number | null | undefined, suffix = '') => (value === null || value === undefined ? '—' : `${value.toLocaleString()}${suffix}`);

/** Shares for every 1,000 views, one decimal; a dash when either number is missing or there are no views yet. */
function sharesPerThousand(shares: number | null | undefined, views: number | null | undefined) {
  if (shares === null || shares === undefined || !views) return '—';
  return (Math.round((shares / views) * 10_000) / 10).toLocaleString();
}

const SOURCE_LABEL: Record<Source, string> = {
  PLATFORM: 'Platform data',
  WAITING: 'Waiting for platform data',
  SAMPLE: 'Test post: sample numbers, not counted',
};

// Views lead in lime; likes take the next colour in the shared chart palette.
const VIEWS_COLOR = seriesColor(0);
const LIKES_COLOR = seriesColor(1);

/** A share as a whole percent, or a dash when there is nothing to divide by. */
const percent = (rate: number, of: number) => (of > 0 ? `${rate}%` : '—');

export default function AnalyticsPage() {
  const { token, notify } = useAuth();
  const router = useRouter();
  const [data, setData] = useState<AnalyticsPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState<Filters>(NO_FILTERS);
  const [applied, setApplied] = useState<Filters>(NO_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);

  // Only the newest answer counts, and a refresh uses the filters chosen last: the numbers read on opening must not
  // put the unfiltered page back over a filter someone applied meanwhile.
  const asked = useRef(0);
  const wanted = useRef<Filters>(NO_FILTERS);
  const load = useCallback(async (filters: Filters) => {
    if (!token) return;
    const turn = ++asked.current;
    const before = wanted.current;
    wanted.current = filters;
    setLoading(true);
    const res = await apiRequest<AnalyticsPayload>(`/api/v1/analytics${queryString(filters)}`, { token });
    if (turn !== asked.current) return;
    setLoading(false);
    if (res.ok && res.json.data) {
      setData(res.json.data);
      setApplied(filters);
      setLoadError('');
    } else {
      wanted.current = before;
      setLoadError(typeof res.json.error === 'string' ? res.json.error : 'Could not load analytics. Try again.');
    }
  }, [token]);

  // Opening the page shows stored numbers at once, then refreshes posts not checked in the last six
  // hours (the server reuses anything newer) and reloads.
  useEffect(() => {
    if (!token) return;
    let active = true;
    void load(NO_FILTERS).then(() => apiRequest('/api/v1/analytics/sync-metrics', { method: 'POST', token }))
      .then((res) => { if (active && res.ok) return load(wanted.current); })
      .catch(() => {});
    return () => { active = false; };
  }, [load, token]);

  async function syncMetrics() {
    if (!token || busy) return;
    setBusy(true);
    const res = await apiRequest<{ syncedCount: number }>('/api/v1/analytics/sync-metrics', { method: 'POST', token });
    setBusy(false);
    if (res.ok && res.json.data) {
      await load(wanted.current);
      notify(`Updated numbers for ${res.json.data.syncedCount} ${res.json.data.syncedCount === 1 ? 'clip' : 'clips'}.`, 'success');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not update the numbers. Try again.', 'error');
    }
  }

  async function scanChannels() {
    if (!token) return;
    setBusy(true);
    const res = await apiRequest<ChannelScanResult>('/api/v1/monitor/scan', { method: 'POST', token, body: {} });
    setBusy(false);
    if (res.ok && res.json.data) {
      await load(wanted.current);
      notify(describeChannelScan(res.json.data), res.json.data.creatorsScanned ? 'success' : 'error');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not check the channels. Try again.', 'error');
    }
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
      const blob = await res.blob();
      const filename = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'clip-network-analytics.csv';
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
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

  const set = (key: keyof Filters) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setDraft((current) => ({ ...current, [key]: event.target.value }));
  const filtered = Object.values(applied).some(Boolean);
  const drafted = Object.values(draft).some(Boolean);
  const activeFilters = Object.values(applied).filter(Boolean).length;
  const clearFilters = () => { setDraft(NO_FILTERS); void load(NO_FILTERS); };
  // Nothing has been posted at all: the page's job is to get the first clip out.
  const noPosts = data !== null && !filtered && data.totals.totalPosts === 0;
  const clearAction = { label: 'Clear filters', onClick: clearFilters, icon: X };

  /** What to do next for each kind of insight, so a win can be repeated straight away. */
  function insightAction(category: string): { label: string; href: string } | null {
    if (!data) return null;
    if (category === 'DISTRIBUTION') return { label: 'Post another clip', href: '/clips?status=ready' };
    if (category === 'CONTENT_HOOK') {
      const top = data.topPosts.find((p) => p.source === 'PLATFORM');
      return top ? { label: 'Open the clip', href: `/clips/${top.clipId}` } : null;
    }
    if (category === 'COMPLIANCE') {
      return data.totals.pendingCount > 0
        ? { label: 'Review waiting clips', href: '/approvals' }
        : { label: 'See campaigns', href: '/campaigns' };
    }
    if (category === 'GETTING_STARTED') return { label: 'Find a clip to post', href: '/clips?status=ready' };
    return null;
  }

  // One lime button at a time: an empty part of the page asks for its own next step, an open filter form for Apply,
  // and otherwise it is Update numbers in the header. Only the first empty part gets a button.
  const emptyPart = !data || noPosts ? null
    : data.timeSeries.length === 0 ? 'views' : data.platformBreakdown.length === 0 ? 'platforms' : data.topPosts.length === 0 ? 'clips' : null;
  const formOpen = data !== null && !noPosts && filtersOpen;
  const actionFor = (part: string, action: EmptyAction) => (emptyPart === part && !formOpen ? action : undefined);

  const panel = 'min-w-0 rounded-xl border border-border surface';

  return (
    <AppShell
      title="Analytics"
      subtitle="How your posted clips are performing."
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={scanChannels} disabled={busy}>
            <Radio className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Check channels
          </Button>
          {/* With no views yet the same button sits in the empty chart, where the question comes up. */}
          {!noPosts && !(emptyPart === 'views' && !filtered && !formOpen) && (
            <Button size="sm" variant={emptyPart || formOpen ? 'outline' : 'default'} onClick={syncMetrics} disabled={busy}>
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 motion-reduce:animate-none ${busy ? 'animate-spin' : ''}`} aria-hidden /> Update numbers
            </Button>
          )}
        </div>
      }
    >
      <PageStack>
        {loadError && (
          <div role="alert" className="flex items-center gap-3 text-sm">
            <span>{loadError}</span>
            <Button size="sm" variant="outline" onClick={() => void load(data ? applied : NO_FILTERS)}>Try again</Button>
          </div>
        )}
        {!data ? !loadError && (
          <SkeletonRegion label="Loading analytics" className="space-y-10">
            <div className="space-y-4">
              <Skeleton className="h-6 w-40" />
              <Skeleton className="h-5 w-72 max-w-full" />
              <SkeletonTiles count={4} className="lg:grid-cols-4" />
              <SkeletonTiles count={4} className="lg:grid-cols-4" />
            </div>
            <div className="grid gap-x-6 gap-y-10 lg:grid-cols-12">
              <div className="space-y-4 lg:col-span-8"><Skeleton className="h-6 w-56" /><Skeleton className="h-80 w-full rounded-xl" /></div>
              <div className="space-y-4 lg:col-span-4"><Skeleton className="h-6 w-40" /><Skeleton className="h-32 w-full rounded-xl" /></div>
            </div>
          </SkeletonRegion>
        ) : noPosts ? (
          <>
            <EmptyState
              icon={Send}
              title="No posted clips yet"
              description="Numbers appear after a clip posts."
              action={{ label: 'Find a clip to post', href: '/clips?status=ready', icon: Film }}
            />
            <PipelineStrip totals={data.totals} />
          </>
        ) : (
          <>
            {/* Headline numbers first, with where they come from, filters and export in the header. */}
            <Section
              id="totals"
              title="Totals"
              action={
                <>
                  <Button size="sm" variant={filtersOpen || filtered ? 'secondary' : 'ghost'} aria-expanded={filtersOpen}
                    aria-controls="analytics-filters" onClick={() => setFiltersOpen((open) => !open)}>
                    <SlidersHorizontal className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                    Filters{activeFilters ? ` (${activeFilters})` : ''}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={downloading} onClick={() => void downloadCsv()}>
                    <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden /> {downloading ? 'Downloading…' : 'Download CSV'}
                  </Button>
                </>
              }
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <Badge variant="outline" className="text-xs" title={data.disclaimer}>{describeScope(data.scope)}</Badge>
                <span className="tabular-nums">
                  {data.totals.publishedCount} posted · {data.totals.postsWithPlatformNumbers} with platform numbers
                  {data.totals.waitingForNumbersCount ? ` · ${data.totals.waitingForNumbersCount} waiting for numbers` : ''}
                  {data.totals.samplePostsCount ? ` · ${data.totals.samplePostsCount} test ${data.totals.samplePostsCount === 1 ? 'post' : 'posts'} not counted` : ''}
                </span>
              </div>

              {filtersOpen && (
                <form
                  id="analytics-filters"
                  onSubmit={(event) => { event.preventDefault(); void load(draft); }}
                  className={`${panel} grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6`}
                  aria-label="Filter analytics"
                >
                  <div className="space-y-1">
                    <Label htmlFor="analytics-from">Posted from</Label>
                    <Input id="analytics-from" type="date" value={draft.from} max={draft.to || undefined} onChange={set('from')} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="analytics-to">to</Label>
                    <Input id="analytics-to" type="date" value={draft.to} min={draft.from || undefined} onChange={set('to')} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="analytics-platform">Platform</Label>
                    <Select id="analytics-platform" value={draft.platform} onChange={set('platform')}>
                      <option value="">All platforms</option>
                      {data.filterOptions.platforms.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="analytics-account">Account</Label>
                    <Select id="analytics-account" value={draft.accountId} onChange={set('accountId')}>
                      <option value="">All accounts</option>
                      {data.filterOptions.accounts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="analytics-creator">Creator</Label>
                    <Select id="analytics-creator" value={draft.creatorId} onChange={set('creatorId')}>
                      <option value="">All creators</option>
                      {data.filterOptions.creators.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="analytics-campaign">Campaign</Label>
                    <Select id="analytics-campaign" value={draft.campaignId} onChange={set('campaignId')}>
                      <option value="">All campaigns</option>
                      {data.filterOptions.campaigns.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </Select>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-3 xl:col-span-6">
                    <Button type="submit" size="sm" disabled={loading}>{loading ? 'Loading…' : 'Apply filters'}</Button>
                    <Button type="button" size="sm" variant="ghost" disabled={loading || (!filtered && !drafted)} onClick={clearFilters}>
                      Clear
                    </Button>
                    <span className="text-xs text-muted-foreground">{data.disclaimer}</span>
                  </div>
                </form>
              )}

              <Scoreboard totals={data.totals} />
            </Section>

            {(data.accountBreakdown?.length ?? 0) > 0 && (
              <Section id="accounts" title="Your accounts" count={data.accountBreakdown!.length}>
                <AccountCards accounts={data.accountBreakdown!} />
              </Section>
            )}

            {/* The trend and what to do about it, side by side. */}
            <div className="grid gap-x-6 gap-y-10 lg:grid-cols-12">
              <Section id="views-chart" title="Views and likes by day posted" className="min-w-0 lg:col-span-8">
                <div className={`${panel} h-80 w-full p-4`}>
                  {data.timeSeries.length === 0 ? (
                    filtered ? (
                      <EmptyState compact className="h-full border-0" icon={BarChart3} title="No posts match these filters"
                        description="Try a wider date range or fewer filters." action={actionFor('views', clearAction)} />
                    ) : (
                      <EmptyState compact className="h-full border-0" icon={BarChart3} title="No views yet"
                        description="Views usually appear within a day of posting."
                        action={actionFor('views', { label: busy ? 'Updating…' : 'Update numbers', onClick: () => void syncMetrics(), icon: RefreshCw })} />
                    )
                  ) : (
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={data.timeSeries} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID} vertical={false} />
                        <XAxis dataKey="label" tick={CHART_AXIS_TICK} tickLine={false} axisLine={{ stroke: CHART_GRID }} minTickGap={16} />
                        <YAxis tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} width={44} tickFormatter={compactNumber} allowDecimals={false} />
                        <Tooltip {...CHART_TOOLTIP} cursor={CHART_LINE_CURSOR} />
                        <Legend wrapperStyle={{ fontSize: '12px' }} formatter={(value) => <span className="text-foreground">{value}</span>} />
                        <Area type="monotone" dataKey="views" name="Views" stroke={VIEWS_COLOR} strokeWidth={2} fillOpacity={0.12} fill={VIEWS_COLOR} />
                        <Area type="monotone" dataKey="likes" name="Likes" stroke={LIKES_COLOR} strokeWidth={2} fillOpacity={0.08} fill={LIKES_COLOR} />
                      </AreaChart>
                    </ResponsiveContainer>
                  )}
                </div>
              </Section>

              <Section id="insights" title="What is working" count={data.insights.length || undefined} className="min-w-0 lg:col-span-4">
                {data.insights.map((ins) => {
                  const next = insightAction(ins.category);
                  return (
                    <div key={ins.title} className={`${panel} space-y-1.5 p-4`}>
                      <p className="text-xs font-mono text-muted-foreground">{humanize(ins.category)}</p>
                      <h3 className="font-display text-sm font-semibold">{ins.title}</h3>
                      <p className="text-xs leading-relaxed text-muted-foreground">{ins.detail}</p>
                      {next && (
                        <Link href={next.href}
                          className="group inline-flex items-center gap-0.5 rounded-sm pt-1 text-xs font-medium text-primary hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
                          {next.label}
                          <ArrowRight aria-hidden className="h-3.5 w-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none group-hover:translate-x-0.5" />
                        </Link>
                      )}
                    </div>
                  );
                })}
              </Section>
            </div>

            <div className="grid gap-x-6 gap-y-10 lg:grid-cols-12">
              <Section id="platform-chart" title="Views by platform" className="min-w-0 lg:col-span-5">
                {data.platformBreakdown.length === 0 ? (
                  <div className={`${panel} p-4`}>
                    {filtered ? (
                      <EmptyState compact className="border-0" icon={BarChart3} title="No posts match these filters" action={actionFor('platforms', clearAction)} />
                    ) : (
                      <EmptyState compact className="border-0" icon={BarChart3} title="No platform numbers yet"
                        description="Post a clip to a connected account to compare platforms."
                        action={actionFor('platforms', { label: 'Find a clip to post', href: '/clips?status=ready', icon: Film })} />
                    )}
                  </div>
                ) : <PlatformShare rows={data.platformBreakdown} />}
              </Section>
              <Section id="posting-times" title="Best time to post" className="min-w-0 lg:col-span-7">
                <PostingTimes times={data.postTimes ?? []} />
              </Section>
            </div>

            <Section id="posted-clips" title="Posted clips" count={data.topPosts.length}>
              {data.topPosts.length === 0 ? (
                <div>
                  {filtered ? (
                    <EmptyState compact icon={Film} title="No posted clips match these filters" action={actionFor('clips', clearAction)} />
                  ) : (
                    <EmptyState compact icon={Film} title="No posted clips yet"
                      description="Posted clips are listed here with their numbers."
                      action={actionFor('clips', { label: 'Find a clip to post', href: '/clips?status=ready', icon: Film })} />
                  )}
                </div>
              ) : (
                <div className={`${panel} overflow-x-auto`}>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Clip</TableHead>
                        <TableHead>Account</TableHead>
                        <TableHead>Posted</TableHead>
                        <TableHead>Views</TableHead>
                        <TableHead>Likes</TableHead>
                        <TableHead>Comments</TableHead>
                        <TableHead>Shares</TableHead>
                        <TableHead title="Shares for every 1,000 views. Platforms weigh shares and sends most when showing a clip to new people.">Shares per 1,000 views</TableHead>
                        <TableHead title="How much of the clip the average viewer watched, and on Instagram how many swiped away in the first seconds.">Watched</TableHead>
                        <TableHead>Numbers</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody className="tabular-nums">
                      {data.topPosts.map((p) => (
                        // The whole row opens the clip; the title link is what keyboard and screen reader users reach.
                        <TableRow key={p.postId} onClick={(event) => {
                            if ((event.target as HTMLElement).closest('a, button') || window.getSelection()?.toString()) return;
                            router.push(`/clips/${p.clipId}`);
                          }}
                          className={`cursor-pointer transition-colors hover:bg-muted/50 focus-within:bg-muted/50 ${p.source === 'SAMPLE' ? 'text-muted-foreground' : ''}`}>
                          <TableCell className="min-w-[12rem] font-medium">
                            <Link href={`/clips/${p.clipId}`}
                              className="rounded-sm hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                              {p.title}
                            </Link>
                          </TableCell>
                          <TableCell className="text-muted-foreground">{p.accountHandle} ({humanize(p.platform)})</TableCell>
                          <TableCell className="font-mono text-muted-foreground">{p.publishedAt ? p.publishedAt.slice(0, 10) : '—'}</TableCell>
                          <TableCell className="font-mono font-semibold">{show(p.views)}</TableCell>
                          <TableCell className="font-mono">{show(p.likes)}</TableCell>
                          <TableCell className="font-mono">{show(p.comments)}</TableCell>
                          <TableCell className="font-mono">{show(p.shares)}</TableCell>
                          <TableCell className="font-mono">{sharesPerThousand(p.shares, p.views)}</TableCell>
                          <TableCell className="font-mono">
                            {show(p.avgViewPct === null || p.avgViewPct === undefined ? null : Math.round(p.avgViewPct), '%')}
                            {p.skipRatePct !== null && p.skipRatePct !== undefined && (
                              <span className="block font-sans text-muted-foreground">{Math.round(p.skipRatePct)}% swiped away</span>
                            )}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className="text-xs" title={p.metricsError ?? undefined}>{SOURCE_LABEL[p.source]}</Badge>
                            {p.metricsError && <span className="mt-1 block text-xs text-muted-foreground">{p.metricsError}</span>}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </Section>
          </>
        )}
      </PageStack>
    </AppShell>
  );
}

/**
 * The quieter numbers about getting clips out (watch time, brand check, approvals, posts), in one slim
 * strip under the headline totals so they never push the chart down.
 */
function PipelineStrip({ totals }: { totals: AnalyticsPayload['totals'] }) {
  // Both rates come from the server: approved clips out of every clip, and posts that went out
  // out of every post (including ones still scheduled or waiting for approval).
  const items: { label: string; value: string; hint?: string }[] = [
    { label: 'Average watch time', value: show(totals.avgWatchTimeSec, ' s') },
    { label: 'Brand check pass', value: percent(totals.compliancePassRate, totals.totalClips) },
    {
      label: 'Clips approved',
      value: percent(totals.approvalRate, totals.totalClips),
      hint: `${totals.approvedCount} of ${totals.totalClips} ${totals.totalClips === 1 ? 'clip' : 'clips'}`
        + (totals.pendingCount ? ` · ${totals.pendingCount} waiting` : ''),
    },
    {
      label: 'Posts published',
      value: percent(totals.publishSuccessRate, totals.totalPosts),
      hint: `${totals.publishedCount} of ${totals.totalPosts} ${totals.totalPosts === 1 ? 'post' : 'posts'}`,
    },
  ];
  // Before the first post only approvals mean anything; empty watch time, "0% posted" and "100% brand check" wait.
  const shown = totals.publishedCount > 0 ? items : items.filter((m) => m.label === 'Clips approved');
  return <StatStrip stats={shown.map((m): Stat => ({ label: m.label, value: m.value, sub: m.hint }))} />;
}

/**
 * The headline of Analytics as one board instead of a wall of eight equal tiles: views large on the left with
 * likes, comments and shares under it, and on the right three rulers for getting clips out (approved, posted,
 * brand check) plus watch time. One number leads; the rest supports it.
 */
function Scoreboard({ totals }: { totals: AnalyticsPayload['totals'] }) {
  const reactions = [
    { label: 'Likes', value: show(totals.totalLikes) },
    { label: 'Comments', value: show(totals.totalComments) },
    { label: 'Shares', value: show(totals.totalShares) },
  ];
  const rulers = [
    {
      label: 'Clips approved', rate: totals.approvalRate, of: totals.totalClips,
      detail: `${totals.approvedCount} of ${totals.totalClips}${totals.pendingCount ? `, ${totals.pendingCount} waiting` : ''}`,
    },
    { label: 'Posts out', rate: totals.publishSuccessRate, of: totals.totalPosts, detail: `${totals.publishedCount} of ${totals.totalPosts}` },
    { label: 'Brand check pass', rate: totals.compliancePassRate, of: totals.totalClips, detail: `${totals.totalClips} checked` },
  // Before the first post a "0% posted" and a "100% brand check" say nothing useful, so only approvals show.
  ].filter((r) => totals.publishedCount > 0 || r.label === 'Clips approved');
  return (
    <div className="grid overflow-hidden rounded-lg border border-border surface lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]">
      <div className="flex flex-col justify-between gap-6 p-6">
        <div>
          <p className="font-mono text-xs text-muted-foreground">Views</p>
          <p className="mt-2 font-display text-5xl font-bold leading-none tracking-tight tabular-nums">{show(totals.totalViews)}</p>
          <p className="mt-2 text-sm text-muted-foreground">From {totals.publishedCount.toLocaleString()} posted {totals.publishedCount === 1 ? 'clip' : 'clips'}</p>
        </div>
        <dl className="grid grid-cols-3 gap-4 border-t border-border pt-4">
          {reactions.map((r) => (
            <div key={r.label} className="min-w-0">
              <dt className="font-mono text-xs text-muted-foreground">{r.label}</dt>
              <dd className="mt-1 font-display text-xl font-semibold tabular-nums">{r.value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="space-y-4 border-t border-border p-6 lg:border-l lg:border-t-0">
        <p className="text-sm font-medium">From clip to post</p>
        <ul className="space-y-4">
          {rulers.map((r) => {
            const known = r.of > 0;
            return (
              <li key={r.label} className="space-y-1.5">
                <p className="flex items-baseline justify-between gap-3 text-sm">
                  <span>{r.label}</span>
                  <span className="flex items-baseline gap-2">
                    <span className="text-xs text-muted-foreground tabular-nums">{known ? r.detail : ''}</span>
                    <span className="font-mono font-medium tabular-nums">{percent(r.rate, r.of)}</span>
                  </span>
                </p>
                <div role="meter" aria-label={r.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={known ? r.rate : 0}
                  className="h-1.5 overflow-hidden rounded-[3px] bg-secondary">
                  <span className="block h-full rounded-[3px] bg-foreground/75" style={{ width: `${known ? Math.min(100, Math.max(0, r.rate)) : 0}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
        {totals.publishedCount === 0 && (
          <p className="text-sm text-muted-foreground">Posting and brand check rates show here after your first post.</p>
        )}
        <p className="flex items-baseline justify-between gap-3 border-t border-border pt-3 text-sm">
          <span className="text-muted-foreground">Average watch time</span>
          <span className="font-mono tabular-nums">{show(totals.avgWatchTimeSec, ' s')}</span>
        </p>
      </div>
    </div>
  );
}
