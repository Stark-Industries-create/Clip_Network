'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Download, Radio, RefreshCw } from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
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
import { useAuth } from '@/components/providers/AuthProvider';
import { API_BASE, apiRequest, describeChannelScan, type ChannelScanResult } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { Select } from '@/components/ui/select';
import { Skeleton, SkeletonRegion, SkeletonTiles } from '@/components/ui/skeleton';
import { CHART_AXIS_TICK, CHART_BAR_CURSOR, CHART_GRID, CHART_LINE_CURSOR, CHART_TOOLTIP, compactNumber, seriesColor } from '@/lib/chart-colors';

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

  const load = useCallback(async (filters: Filters) => {
    if (!token) return;
    setLoading(true);
    const res = await apiRequest<AnalyticsPayload>(`/api/v1/analytics${queryString(filters)}`, { token });
    setLoading(false);
    if (res.ok && res.json.data) {
      setData(res.json.data);
      setApplied(filters);
      setLoadError('');
    } else {
      setLoadError(typeof res.json.error === 'string' ? res.json.error : 'Could not load analytics.');
    }
  }, [token]);

  // Opening the page shows stored numbers at once, then refreshes posts not checked in the last six
  // hours (the server reuses anything newer) and reloads.
  useEffect(() => {
    if (!token) return;
    let active = true;
    void load(NO_FILTERS).then(() => apiRequest('/api/v1/analytics/sync-metrics', { method: 'POST', token }))
      .then((res) => { if (active && res.ok) return load(NO_FILTERS); })
      .catch(() => {});
    return () => { active = false; };
  }, [load, token]);

  async function syncMetrics() {
    if (!token) return;
    setBusy(true);
    const res = await apiRequest<{ syncedCount: number }>('/api/v1/analytics/sync-metrics', { method: 'POST', token });
    setBusy(false);
    if (res.ok && res.json.data) {
      await load(applied);
      notify(`Checked the numbers for ${res.json.data.syncedCount} posted ${res.json.data.syncedCount === 1 ? 'clip' : 'clips'}.`, 'success');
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
      await load(applied);
      notify(describeChannelScan(res.json.data), res.json.data.creatorsScanned ? 'success' : 'error');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not scan channels. Retry.', 'error');
    }
  }

  async function downloadCsv() {
    if (!token || downloading) return;
    setDownloading(true);
    try {
      const res = await fetch(`${API_BASE}/api/v1/analytics/export${queryString(applied)}`, { credentials: 'include' });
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
      notify(error instanceof Error && error.message && !/fetch/i.test(error.message)
        ? error.message : 'Could not download the numbers. Check your connection and try again.', 'error');
    } finally {
      setDownloading(false);
    }
  }

  const set = (key: keyof Filters) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setDraft((current) => ({ ...current, [key]: event.target.value }));
  const filtered = Object.values(applied).some(Boolean);
  const drafted = Object.values(draft).some(Boolean);

  return (
    <AppShell
      title="Analytics"
      subtitle="How your posted clips are performing."
      breadcrumb="INSIGHTS / ANALYTICS"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={scanChannels} disabled={busy}>
            <Radio className="mr-1.5 h-3.5 w-3.5 text-primary" /> Check channels now
          </Button>
          <Button size="sm" onClick={syncMetrics} disabled={busy}>
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} /> Update numbers
          </Button>
        </div>
      }
    >
      {loadError && (
        <div role="alert" className="mb-4 flex items-center gap-3 text-sm">
          <span>{loadError}</span>
          <Button size="sm" variant="outline" onClick={() => void load(data ? applied : NO_FILTERS)}>Retry</Button>
        </div>
      )}
      {!data ? !loadError && (
        <SkeletonRegion label="Loading analytics" className="space-y-6">
          <SkeletonTiles count={8} className="lg:grid-cols-4" />
          <Skeleton className="h-72 w-full rounded-xl" />
        </SkeletonRegion>
      ) : (
        <div className="space-y-6">
          <form
            onSubmit={(event) => { event.preventDefault(); void load(draft); }}
            className="grid gap-3 rounded-lg border border-border bg-card p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6"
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
            <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-3 xl:col-span-6">
              <Button type="submit" size="sm" disabled={loading}>{loading ? 'Loading…' : 'Apply filters'}</Button>
              <Button type="button" size="sm" variant="ghost" disabled={loading || (!filtered && !drafted)}
                onClick={() => { setDraft(NO_FILTERS); void load(NO_FILTERS); }}>
                Clear
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={downloading} onClick={() => void downloadCsv()}>
                <Download className="mr-1 h-3.5 w-3.5" /> {downloading ? 'Downloading…' : 'Download CSV'}
              </Button>
            </div>
          </form>

          <div className="rounded-md border border-border bg-card px-4 py-3 text-xs text-muted-foreground flex flex-wrap items-center justify-between gap-2">
            <span>
              <strong className="text-foreground">Where these numbers come from:</strong> {data.disclaimer}
            </span>
            <Badge variant="outline" className="text-[11px]">{describeScope(data.scope)}</Badge>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            {([
              { label: 'Views', value: show(data.totals.totalViews) },
              { label: 'Likes', value: show(data.totals.totalLikes) },
              { label: 'Comments', value: show(data.totals.totalComments) },
              { label: 'Shares', value: show(data.totals.totalShares) },
              { label: 'Average watch time', value: show(data.totals.avgWatchTimeSec, ' s') },
              { label: 'Brand check pass', value: percent(data.totals.compliancePassRate, data.totals.totalClips) },
              // Both rates come from the server: approved clips out of every clip, and posts that went out
              // out of every post (including ones still scheduled or waiting for approval).
              {
                label: 'Clips approved',
                value: percent(data.totals.approvalRate, data.totals.totalClips),
                hint: `${data.totals.approvedCount} of ${data.totals.totalClips} ${data.totals.totalClips === 1 ? 'clip' : 'clips'}`
                  + (data.totals.pendingCount ? ` · ${data.totals.pendingCount} waiting` : ''),
              },
              {
                label: 'Posts published',
                value: percent(data.totals.publishSuccessRate, data.totals.totalPosts),
                hint: `${data.totals.publishedCount} of ${data.totals.totalPosts} ${data.totals.totalPosts === 1 ? 'post' : 'posts'}`,
              },
            ] as { label: string; value: string; hint?: string }[]).map((m) => (
              <div key={m.label} className="min-w-0 space-y-1 rounded-lg border border-border bg-card p-4">
                <div className="text-[11px] text-muted-foreground">{m.label}</div>
                <div className="font-display text-xl font-semibold tabular-nums">{m.value}</div>
                {m.hint && <div className="truncate text-[11px] tabular-nums text-muted-foreground" title={m.hint}>{m.hint}</div>}
              </div>
            ))}
          </div>
          <p className="-mt-3 text-[11px] text-muted-foreground">
            {data.totals.publishedCount} posted · {data.totals.postsWithPlatformNumbers} with platform numbers
            {data.totals.waitingForNumbersCount ? ` · ${data.totals.waitingForNumbersCount} waiting for numbers` : ''}
            {data.totals.samplePostsCount ? ` · ${data.totals.samplePostsCount} test ${data.totals.samplePostsCount === 1 ? 'post' : 'posts'} not counted` : ''}
          </p>

          <div className="grid gap-6 lg:grid-cols-12">
            <div className="min-w-0 lg:col-span-7 rounded-lg border border-border bg-card p-4 sm:p-5 space-y-3">
              <div className="text-sm font-display font-semibold">Views and likes by day posted</div>
              <div className="h-72 w-full">
                {data.timeSeries.length === 0 ? (
                  <div className="h-full flex items-center justify-center rounded border border-dashed border-border px-4 text-center text-xs text-muted-foreground">
                    {filtered ? 'No posts with platform numbers match these filters.' : 'Views appear here once posts on connected accounts have platform numbers.'}
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={data.timeSeries} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                      <defs>
                        <linearGradient id="viewsArea" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor={VIEWS_COLOR} stopOpacity={0.35} />
                          <stop offset="95%" stopColor={VIEWS_COLOR} stopOpacity={0.02} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID} vertical={false} />
                      <XAxis dataKey="label" tick={CHART_AXIS_TICK} tickLine={false} axisLine={{ stroke: CHART_GRID }} minTickGap={16} />
                      <YAxis tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} width={44} tickFormatter={compactNumber} allowDecimals={false} />
                      <Tooltip {...CHART_TOOLTIP} cursor={CHART_LINE_CURSOR} />
                      <Legend wrapperStyle={{ fontSize: '11px' }} />
                      <Area type="monotone" dataKey="views" name="Views" stroke={VIEWS_COLOR} strokeWidth={2} fill="url(#viewsArea)" />
                      <Area type="monotone" dataKey="likes" name="Likes" stroke={LIKES_COLOR} strokeWidth={2} fillOpacity={0.08} fill={LIKES_COLOR} />
                    </AreaChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>

            <div className="min-w-0 lg:col-span-5 rounded-lg border border-border bg-card p-4 sm:p-5 space-y-3">
              <div className="text-sm font-display font-semibold">Views by platform</div>
              <div className="h-72 w-full">
                {data.platformBreakdown.length === 0 ? (
                  <div className="h-full flex items-center justify-center rounded border border-dashed border-border px-4 text-center text-xs text-muted-foreground">
                    {filtered ? 'No posts with platform numbers match these filters.' : 'Post a clip to a connected account to compare platforms.'}
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.platformBreakdown.map((row) => ({ ...row, platform: humanize(row.platform) }))} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID} vertical={false} />
                      <XAxis dataKey="platform" tick={{ ...CHART_AXIS_TICK, fontSize: 10 }} tickLine={false} axisLine={{ stroke: CHART_GRID }} />
                      <YAxis tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} width={44} tickFormatter={compactNumber} allowDecimals={false} />
                      <Tooltip {...CHART_TOOLTIP} cursor={CHART_BAR_CURSOR} />
                      <Legend wrapperStyle={{ fontSize: '11px' }} />
                      <Bar dataKey="views" name="Views" fill={VIEWS_COLOR} radius={[4, 4, 0, 0]} />
                      <Bar dataKey="likes" name="Likes" fill={LIKES_COLOR} radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            {data.insights.map((ins) => (
              <div key={ins.title} className="rounded-lg border border-border bg-card p-5 space-y-1.5">
                <div className="text-[11px] text-primary">{humanize(ins.category)}</div>
                <div className="font-display text-sm font-semibold">{ins.title}</div>
                <p className="text-xs leading-relaxed text-muted-foreground">{ins.detail}</p>
              </div>
            ))}
          </div>

          <div className="rounded-lg border border-border bg-card overflow-hidden">
            <div className="border-b border-border px-5 py-3.5 text-sm font-display font-semibold">
              Posted clips ({data.topPosts.length})
            </div>
            {data.topPosts.length === 0 ? (
              <div className="p-8 text-center text-xs text-muted-foreground">
                {filtered ? 'No posted clips match these filters.' : 'No posted clips yet.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-border text-muted-foreground">
                    <tr>
                      <th className="p-3.5">Clip</th>
                      <th className="p-3.5">Account</th>
                      <th className="p-3.5">Posted</th>
                      <th className="p-3.5">Views</th>
                      <th className="p-3.5">Likes</th>
                      <th className="p-3.5">Comments</th>
                      <th className="p-3.5">Shares</th>
                      <th className="p-3.5">Numbers</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border tabular-nums">
                    {data.topPosts.map((p) => (
                      // The whole row opens the clip; the title link is what keyboard and screen reader users reach.
                      <tr key={p.postId}
                        onClick={(event) => {
                          if ((event.target as HTMLElement).closest('a, button') || window.getSelection()?.toString()) return;
                          router.push(`/clips/${p.clipId}`);
                        }}
                        className={`cursor-pointer transition-colors hover:bg-muted/50 focus-within:bg-muted/50 ${p.source === 'SAMPLE' ? 'text-muted-foreground' : ''}`}>
                        <td className="min-w-[12rem] p-3.5 font-medium">
                          <Link href={`/clips/${p.clipId}`}
                            className="rounded-sm hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                            {p.title}
                          </Link>
                        </td>
                        <td className="p-3.5 text-muted-foreground">{p.accountHandle} ({humanize(p.platform)})</td>
                        <td className="p-3.5 font-mono text-muted-foreground">{p.publishedAt ? p.publishedAt.slice(0, 10) : '—'}</td>
                        <td className="p-3.5 font-mono font-semibold">{show(p.views)}</td>
                        <td className="p-3.5 font-mono">{show(p.likes)}</td>
                        <td className="p-3.5 font-mono">{show(p.comments)}</td>
                        <td className="p-3.5 font-mono">{show(p.shares)}</td>
                        <td className="p-3.5">
                          <Badge variant="outline" className="text-[11px]" title={p.metricsError ?? undefined}>{SOURCE_LABEL[p.source]}</Badge>
                          {p.metricsError && <span className="mt-1 block text-[11px] text-muted-foreground">{p.metricsError}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </AppShell>
  );
}
