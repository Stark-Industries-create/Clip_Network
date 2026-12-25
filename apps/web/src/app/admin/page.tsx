'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, BarChart3, CheckCircle2, CircleAlert, Users } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Globe } from '@/components/admin/console/Globe';
import { EventFeed, LocationNote, toPulses, type GlobeData } from '@/components/admin/console/live';
import {
  AdminPage, CHART, ChartKey, DataBoundary, DataTable, EmptyState, Frame, LoadingPanel, LoadingSheet, Panel, RefreshControl, Section,
  Segmented, Td, Th, queryString, useAdminData,
} from '@/components/admin/console/kit';
import {
  dayLabel, formatDuration, formatNumber, percentChange,
} from '@/components/admin/console/format';
import { TrendArea } from '@/components/admin/console/figures';
import { OverviewKpis, WithTrend, type Kpis, type OnlineCount } from '@/components/admin/console/kpis';
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge';
import { planLabel } from '@/components/admin/admin-labels';
import { cn } from '@/lib/utils';

/** GET /api/v1/admin/console/overview (apps/api/src/admin-console-routes.ts). */
interface Overview {
  range: { days: number; from: string; to: string };
  revenue: {
    mrrUsd: number; payingWorkspaces: number; pastDueWorkspaces: number;
    collected: Array<{ currency: string; cents: number }>; collectedBefore: Array<{ currency: string; cents: number }>;
    failedPayments: number; paymentsConfigured: boolean;
  };
  signups: { current: number; previous: number; totalUsers: number };
  /** Missing from an API older than this page. */
  online?: OnlineCount;
  activeUsers: { last24h: number; last7d: number; last30d: number };
  workspaces: { total: number; newInRange: number };
  clips: { rendered: number; renderedBefore: number };
  failures: { clips: number; posts: number; versions: number };
  queue: { waiting: number; oldestWaitSec: number | null; workers: number; running: number; advice: string };
  support: { open: number; urgent: number };
  series: Array<{ date: string; signups: number; revenueCents: number; clips: number; failed: number }>;
}

/** Only the counts of GET /api/v1/admin/jobs?state=FAILED&days=7: what failed in the last week and still is. */
interface FailedNow { counts: { FAILED: number } }

interface Watch {
  total: number;
  watchlist: Array<{ workspaceId: string; workspaceName: string; ownerEmail: string | null; planTier: string; quotaPct: number; signal: string }>;
}

const RANGES = [
  { value: 7, label: '7 days' },
  { value: 30, label: '30 days' },
  { value: 90, label: '90 days' },
];

const WATCH_SIGNAL: Record<string, { label: string; tone: StatusTone }> = {
  PAST_DUE: { label: 'Payment overdue', tone: 'danger' },
  CANCELLED: { label: 'Cancelled', tone: 'danger' },
  QUOTA_PRESSURE: { label: 'Near clip limit', tone: 'warning' },
};

const plural = (n: number, one: string, many: string) => `${formatNumber(n)} ${n === 1 ? one : many}`;

/**
 * Things staff should act on, from the overview figures. Failed jobs count what is failed right now, not the
 * period's failures: a job that was retried and went through no longer needs anyone, so the item clears.
 */
function attentionItems(data: Overview, failedNow: number | null, recordings: Kpis['service']['recordings'] | null) {
  const items: Array<{ text: string; href: string; tone: 'danger' | 'warning' }> = [];
  const { revenue, queue, support } = data;
  if (revenue.pastDueWorkspaces) items.push({ text: `${plural(revenue.pastDueWorkspaces, 'workspace has', 'workspaces have')} an overdue payment`, href: '/admin/subscriptions', tone: 'danger' });
  if (revenue.failedPayments) items.push({ text: `${plural(revenue.failedPayments, 'payment', 'payments')} failed in this period`, href: '/admin/subscriptions', tone: 'danger' });
  if (support.urgent) items.push({ text: `${plural(support.urgent, 'urgent support request is', 'urgent support requests are')} open`, href: '/admin/support', tone: 'danger' });
  if (queue.workers === 0 && queue.waiting > 0) items.push({ text: `No workers are running and ${plural(queue.waiting, 'job is', 'jobs are')} waiting`, href: '/admin/health', tone: 'danger' });
  if ((queue.oldestWaitSec ?? 0) >= 900) items.push({ text: `The oldest job has waited ${formatDuration(queue.oldestWaitSec)}`, href: '/admin/operations?state=WAITING', tone: 'warning' });
  if (recordings?.trend === 'GROWING') items.push({ text: `Recordings arrive faster than they are checked: ${formatNumber(recordings.found24h)} found and ${formatNumber(recordings.checked24h)} checked in 24 hours`, href: '/admin/analytics?view=service', tone: 'warning' });
  if (failedNow) items.push({ text: `${plural(failedNow, 'job has', 'jobs have')} failed in the last 7 days and not gone through since`, href: '/admin/operations?state=FAILED&days=7', tone: 'warning' });
  if (support.open && !support.urgent) items.push({ text: `${plural(support.open, 'support request is', 'support requests are')} open`, href: '/admin/support', tone: 'warning' });
  return items;
}

const ACTIVITY_GRID = 'grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]';

/** The loaded page's sections with placeholders in them, so nothing jumps when the figures arrive. */
function OverviewLoading() {
  return (
    <>
      <Section title="Needs attention"><LoadingPanel rows={2} /></Section>
      <Section title="Business"><LoadingSheet count={4} /></Section>
      <Section title="Service"><LoadingSheet count={4} /></Section>
      <Section title="Workspaces to watch"><LoadingPanel rows={3} /></Section>
      <Section title="Activity">
        <div className={ACTIVITY_GRID}><LoadingPanel rows={8} /><LoadingPanel rows={8} /></div>
      </Section>
    </>
  );
}

export default function AdminOverviewPage() {
  const [days, setDays] = useState(30);
  const overview = useAdminData<Overview>(`/api/v1/admin/console/overview${queryString({ days })}`, { refreshMs: 60_000 });
  const kpis = useAdminData<Kpis>(`/api/v1/admin/console/kpis${queryString({ days })}`, { refreshMs: 120_000 });
  const globe = useAdminData<GlobeData>('/api/v1/admin/console/globe?hours=24', { refreshMs: 30_000 });
  const watch = useAdminData<Watch>('/api/v1/admin/watchlist');
  const failedNow = useAdminData<FailedNow>('/api/v1/admin/jobs?state=FAILED&days=7', { refreshMs: 60_000 });
  const pulses = useMemo(() => (globe.data ? toPulses(globe.data.recent) : []), [globe.data]);

  return (
    <AdminPage
      title="Overview"
      description="What needs a person, then how the business is doing."
      actions={(
        <>
          <Segmented label="Period" value={days} options={RANGES} onChange={setDays} />
          <RefreshControl updatedAt={overview.updatedAt} refreshing={overview.refreshing} onRefresh={() => { void overview.reload(); void kpis.reload(); void globe.reload(); void failedNow.reload(); }} />
        </>
      )}
    >
      <DataBoundary state={overview} loading={<OverviewLoading />}>
        {(data) => {
          const attention = attentionItems(data, failedNow.data?.counts.FAILED ?? null, kpis.data?.service.recordings ?? null);
          const hasClips = data.series.some((p) => p.clips > 0 || p.failed > 0);
          return (
            <>
              <Section title="Needs attention" count={attention.length ? formatNumber(attention.length) : undefined}>
                <Frame>
                  {attention.length ? (
                    <ul className="divide-y divide-border">
                      {attention.map((item) => (
                        <li key={item.text}>
                          <Link href={item.href} className="flex items-center gap-2.5 px-4 py-2.5 text-sm outline-none hover:bg-secondary/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                            <CircleAlert aria-hidden className={cn('h-4 w-4 shrink-0', item.tone === 'danger' ? 'text-destructive' : 'text-warning')} />
                            <span className="flex-1">{item.text}</span>
                            <ArrowRight aria-hidden className="h-3.5 w-3.5 text-muted-foreground" />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="flex items-center gap-2.5 px-4 py-2.5 text-sm text-muted-foreground">
                      <CheckCircle2 aria-hidden className="h-4 w-4 text-success" />
                      Nothing needs a person right now.
                    </p>
                  )}
                </Frame>
              </Section>

              <DataBoundary
                state={kpis}
                loading={(
                  <>
                    <Section title="Business"><LoadingSheet count={4} /></Section>
                    <Section title="Service"><LoadingSheet count={4} /></Section>
                  </>
                )}
              >
                {(k) => (
                  <OverviewKpis
                    kpis={k}
                    online={data.online}
                    signups={{ label: 'Sign-ups', value: <WithTrend value={formatNumber(data.signups.current)} points={data.series.map((p) => p.signups)} label="Sign-ups per day" />, change: percentChange(data.signups.current, data.signups.previous), note: `· ${formatNumber(data.signups.totalUsers)} people in all`, href: '/admin/users' }}
                  />
                )}
              </DataBoundary>

              {/* Shown only when there is someone to watch: an empty list needs no section of its own. */}
              {overview.status === 'ready' && (!watch.data || watch.data.watchlist.length > 0) && (
                <Section
                  title="Workspaces to watch"
                  count={watch.data ? (watch.data.total > 5 ? `5 of ${formatNumber(watch.data.total)}` : formatNumber(watch.data.total)) : undefined}
                  description="Overdue, cancelled or near their clip limit."
                >
                  <DataBoundary state={watch} loading={<LoadingPanel rows={3} />}>
                    {(w) => (
                      <Frame>
                        <DataTable label="Workspaces to watch">
                          <thead><tr><Th>Workspace</Th><Th>Plan</Th><Th>Why</Th><Th align="right">Clip limit used</Th></tr></thead>
                          <tbody className="divide-y divide-border">
                            {w.watchlist.slice(0, 5).map((row) => {
                              const signal = WATCH_SIGNAL[row.signal] ?? { label: row.signal, tone: 'neutral' as StatusTone };
                              return (
                                <tr key={row.workspaceId}>
                                  <Td>
                                    <Link href={`/admin/workspaces?open=${row.workspaceId}`} className="font-medium outline-none hover:underline focus-visible:rounded focus-visible:ring-2 focus-visible:ring-ring">{row.workspaceName}</Link>
                                    <span className="block text-xs text-muted-foreground">{row.ownerEmail ?? 'No owner'}</span>
                                  </Td>
                                  <Td>{planLabel(row.planTier)}</Td>
                                  <Td><StatusBadge tone={signal.tone} size="sm">{signal.label}</StatusBadge></Td>
                                  <Td align="right" className="font-mono">{Math.round(row.quotaPct)}%</Td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </DataTable>
                      </Frame>
                    )}
                  </DataBoundary>
                </Section>
              )}

              <Section
                title="Activity"
                description="Day by day in this period, and where people are right now."
                action={<Link href="/admin/analytics" className="font-mono text-xs text-muted-foreground hover:text-foreground">More analytics</Link>}
              >
                <div className={ACTIVITY_GRID}>
                  <div className="min-w-0 space-y-6">
                    <div className="grid gap-6 md:grid-cols-2">
                      <Panel as="h3" title="Money collected" meta="US dollar payments, adding up">
                        {data.series.some((p) => p.revenueCents !== 0) ? (
                          <TrendArea data={data.series} field="revenueCents" name="Collected" money running color={CHART.good} height={200} />
                        ) : (
                          <EmptyState
                            compact
                            icon={BarChart3}
                            title="No payments in this period"
                            description={data.revenue.paymentsConfigured ? 'Try a longer period.' : 'Creem is not connected yet, so no real payments arrive.'}
                            action={data.revenue.paymentsConfigured ? undefined : { label: 'Connect Creem', href: '/admin/integrations' }}
                            className="m-4"
                          />
                        )}
                      </Panel>
                      <Panel as="h3" title="Sign-ups" meta="per day">
                        {data.series.some((p) => p.signups > 0) ? (
                          <TrendArea data={data.series} field="signups" name="Sign-ups" height={200} />
                        ) : <EmptyState compact icon={BarChart3} title="No sign-ups in this period" description="Try a longer period." className="m-4" />}
                      </Panel>
                    </div>

                    <Panel as="h3" title="Clips made and failed" meta="per day">
                      {hasClips ? (
                        <>
                          <ChartKey items={[{ label: 'Made', color: CHART.ink }, { label: 'Failed', color: CHART.bad }]} />
                          <div className="h-52 px-2 pb-2 pt-3">
                            <ResponsiveContainer width="100%" height="100%">
                              <AreaChart data={data.series} margin={{ top: 4, right: 28, bottom: 0, left: 0 }}>
                                <CartesianGrid stroke={CHART.grid} vertical={false} />
                                <XAxis dataKey="date" tickFormatter={dayLabel} tick={CHART.axis} interval="preserveStartEnd" minTickGap={32} tickLine={false} axisLine={false} />
                                <YAxis allowDecimals={false} tick={CHART.axis} width={40} tickLine={false} axisLine={false} />
                                <Tooltip {...CHART.tooltip} labelFormatter={(label) => dayLabel(String(label))} />
                                <Area isAnimationActive={false} dataKey="clips" name="Made" stroke={CHART.ink} fill={CHART.ink} fillOpacity={0.08} strokeWidth={1.5} type="linear" />
                                <Area isAnimationActive={false} dataKey="failed" name="Failed" stroke={CHART.bad} fill={CHART.bad} fillOpacity={0.12} strokeWidth={1.5} type="linear" />
                              </AreaChart>
                            </ResponsiveContainer>
                          </div>
                        </>
                      ) : (
                        <EmptyState compact icon={BarChart3} title="No clips made in this period" description="Clips appear here once workspaces start recording and rendering." className="m-4" />
                      )}
                    </Panel>
                  </div>

                  <Panel
                    as="h3"
                    title="Live map"
                    meta="last 24 h"
                    actions={<Link href="/admin/live" className="font-mono text-xs text-muted-foreground hover:text-foreground">Open</Link>}
                    bodyClassName="space-y-3"
                  >
                    <DataBoundary state={globe} loading={<LoadingPanel rows={6} className="border-0" />}>
                      {(g) => (
                        <>
                          <div className="px-4 pt-4"><Globe countries={g.countries} pulses={pulses} compact /></div>
                          <div className="px-4"><LocationNote data={g} /></div>
                          {g.recent.length ? (
                            <div className="border-t border-border"><EventFeed recent={g.recent} limit={6} /></div>
                          ) : (
                            <p className="border-t border-border px-4 py-3 text-sm text-muted-foreground">No payments, new accounts or sign-ins in the last 24 hours.</p>
                          )}
                        </>
                      )}
                    </DataBoundary>
                  </Panel>
                </div>
              </Section>
            </>
          );
        }}
      </DataBoundary>
    </AdminPage>
  );
}
