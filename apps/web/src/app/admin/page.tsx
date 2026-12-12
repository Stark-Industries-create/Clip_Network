'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, BarChart3, CheckCircle2, CircleAlert, Users } from 'lucide-react';
import { Area, AreaChart, Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Globe } from '@/components/admin/console/Globe';
import { EventFeed, LocationNote, toPulses, type GlobeData } from '@/components/admin/console/live';
import {
  AdminPage, CHART, ChartKey, DataBoundary, DataTable, EmptyState, Frame, LoadingPanel, LoadingSheet, Panel, RefreshControl, Section,
  Segmented, StatStrip, Td, Th, queryString, toStats, useAdminData,
} from '@/components/admin/console/kit';
import {
  dayLabel, formatDuration, formatMoney, formatMoneyList, formatNumber, formatUsd, percentChange,
} from '@/components/admin/console/format';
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
  activeUsers: { last24h: number; last7d: number; last30d: number };
  workspaces: { total: number; newInRange: number };
  clips: { rendered: number; renderedBefore: number };
  failures: { clips: number; posts: number; versions: number };
  queue: { waiting: number; oldestWaitSec: number | null; workers: number; running: number; advice: string };
  support: { open: number; urgent: number };
  series: Array<{ date: string; signups: number; revenueCents: number; clips: number; failed: number }>;
}

/** Only the counts of GET /api/v1/admin/jobs?state=FAILED: the same current-state figure Clip processing shows. */
interface FailedNow { counts: { FAILED: number } }

interface Watch {
  watchlist: Array<{ workspaceId: string; workspaceName: string; ownerEmail: string; planTier: string; quotaPct: number; signal: string }>;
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

const usd = (list: Array<{ currency: string; cents: number }>) => list.find((row) => row.currency === 'USD')?.cents ?? 0;
const plural = (n: number, one: string, many: string) => `${formatNumber(n)} ${n === 1 ? one : many}`;

/**
 * Things staff should act on, from the overview figures. Failed jobs count what is failed right now, not the
 * period's failures: a job that was retried and went through no longer needs anyone, so the item clears.
 */
function attentionItems(data: Overview, failedNow: number | null) {
  const items: Array<{ text: string; href: string; tone: 'danger' | 'warning' }> = [];
  const { revenue, queue, support } = data;
  if (revenue.pastDueWorkspaces) items.push({ text: `${plural(revenue.pastDueWorkspaces, 'workspace has', 'workspaces have')} an overdue payment`, href: '/admin/subscriptions', tone: 'danger' });
  if (revenue.failedPayments) items.push({ text: `${plural(revenue.failedPayments, 'payment', 'payments')} failed in this period`, href: '/admin/subscriptions', tone: 'danger' });
  if (support.urgent) items.push({ text: `${plural(support.urgent, 'urgent support request is', 'urgent support requests are')} open`, href: '/admin/support', tone: 'danger' });
  if (queue.workers === 0 && queue.waiting > 0) items.push({ text: `No workers are running and ${plural(queue.waiting, 'job is', 'jobs are')} waiting`, href: '/admin/health', tone: 'danger' });
  if ((queue.oldestWaitSec ?? 0) >= 900) items.push({ text: `The oldest job has waited ${formatDuration(queue.oldestWaitSec)}`, href: '/admin/operations', tone: 'warning' });
  if (failedNow) items.push({ text: `${plural(failedNow, 'job has', 'jobs have')} failed and not been tried again`, href: '/admin/operations?state=FAILED', tone: 'warning' });
  if (support.open && !support.urgent) items.push({ text: `${plural(support.open, 'support request is', 'support requests are')} open`, href: '/admin/support', tone: 'warning' });
  return items;
}

function tickInterval(points: number) {
  return points <= 10 ? 0 : Math.ceil(points / 8) - 1;
}

const ACTIVITY_GRID = 'grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]';

/** The loaded page's sections with placeholders in them, so nothing jumps when the figures arrive. */
function OverviewLoading() {
  return (
    <>
      <Section title="Needs attention"><LoadingPanel rows={2} /></Section>
      <Section title="This period">
        <div className="space-y-3"><LoadingSheet count={4} /><LoadingSheet count={4} /></div>
      </Section>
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
  const globe = useAdminData<GlobeData>('/api/v1/admin/console/globe?hours=24', { refreshMs: 30_000 });
  const watch = useAdminData<Watch>('/api/v1/admin/control-center');
  const failedNow = useAdminData<FailedNow>('/api/v1/admin/jobs?state=FAILED', { refreshMs: 60_000 });
  const pulses = useMemo(() => (globe.data ? toPulses(globe.data.recent) : []), [globe.data]);

  return (
    <AdminPage
      title="Overview"
      description="How Clip Network is doing: money, people, clips, and anything that needs a person."
      actions={(
        <>
          <Segmented label="Period" value={days} options={RANGES} onChange={setDays} />
          <RefreshControl updatedAt={overview.updatedAt} refreshing={overview.refreshing} onRefresh={() => { void overview.reload(); void globe.reload(); void failedNow.reload(); }} />
        </>
      )}
    >
      <DataBoundary state={overview} loading={<OverviewLoading />}>
        {(data) => {
          const attention = attentionItems(data, failedNow.data?.counts.FAILED ?? null);
          const failed = data.failures.clips + data.failures.posts + data.failures.versions;
          const hasMoneyOrSignups = data.series.some((p) => p.revenueCents !== 0 || p.signups > 0);
          const hasClips = data.series.some((p) => p.clips > 0 || p.failed > 0);
          const interval = tickInterval(data.series.length);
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

              <Section title="This period" description="Money and people on the first row, work on the second. Each figure opens the page that moves it.">
                <div className="space-y-3">
                  <StatStrip
                    stats={toStats([
                      { label: 'Monthly recurring revenue', value: formatUsd(data.revenue.mrrUsd), note: `${plural(data.revenue.payingWorkspaces, 'workspace', 'workspaces')} paying, at plan prices`, href: '/admin/subscriptions' },
                      {
                        label: 'Collected', value: formatMoneyList(data.revenue.collected),
                        change: data.revenue.paymentsConfigured || usd(data.revenue.collected) ? percentChange(usd(data.revenue.collected), usd(data.revenue.collectedBefore)) : undefined,
                        note: !data.revenue.paymentsConfigured ? 'Dodo Payments not connected' : usd(data.revenue.collectedBefore) ? 'against the previous period' : 'none in the period before',
                        href: '/admin/analytics',
                      },
                      { label: 'Sign-ups', value: formatNumber(data.signups.current), change: percentChange(data.signups.current, data.signups.previous), note: `${formatNumber(data.signups.totalUsers)} accounts in all`, href: '/admin/users' },
                      { label: 'Signed in, last 30 days', value: formatNumber(data.activeUsers.last30d), note: `${formatNumber(data.activeUsers.last24h)} today · ${formatNumber(data.activeUsers.last7d)} this week` },
                    ])}
                  />
                  <StatStrip
                    stats={toStats([
                      { label: 'Workspaces', value: formatNumber(data.workspaces.total), note: `${formatNumber(data.workspaces.newInRange)} new in this period`, href: '/admin/workspaces' },
                      {
                        label: 'Clips made', value: formatNumber(data.clips.rendered), change: percentChange(data.clips.rendered, data.clips.renderedBefore),
                        note: data.clips.renderedBefore ? 'against the previous period' : 'none in the period before',
                      },
                      {
                        // The period's failures include ones retried since, so the red is kept for failures still open.
                        label: 'Failed in this period', value: formatNumber(failed), tone: failedNow.data?.counts.FAILED ? 'danger' : 'default',
                        note: `${formatNumber(data.failures.clips)} clips · ${formatNumber(data.failures.posts)} posts · ${formatNumber(data.failures.versions)} edits`, href: '/admin/operations?state=FAILED',
                      },
                      {
                        label: 'Waiting work', value: formatNumber(data.queue.waiting), tone: data.queue.workers === 0 && data.queue.waiting ? 'danger' : 'default',
                        note: `${plural(data.queue.workers, 'worker', 'workers')} · oldest ${formatDuration(data.queue.oldestWaitSec)}`, href: '/admin/health',
                      },
                    ])}
                  />
                </div>
              </Section>

              {overview.status === 'ready' && (
                <Section
                  title="Workspaces to watch"
                  count={watch.data ? formatNumber(watch.data.watchlist.length) : undefined}
                  description="Overdue, cancelled or near their clip limit."
                >
                  <DataBoundary state={watch} loading={<LoadingPanel rows={3} />}>
                    {(w) => w.watchlist.length ? (
                      <Frame>
                        <DataTable label="Workspaces to watch">
                          <thead><tr><Th>Workspace</Th><Th>Plan</Th><Th>Why</Th><Th align="right">Clip limit used</Th></tr></thead>
                          <tbody className="divide-y divide-border">
                            {w.watchlist.slice(0, 8).map((row) => {
                              const signal = WATCH_SIGNAL[row.signal] ?? { label: row.signal, tone: 'neutral' as StatusTone };
                              return (
                                <tr key={row.workspaceId}>
                                  <Td><span className="font-medium">{row.workspaceName}</span><span className="block text-xs text-muted-foreground">{row.ownerEmail}</span></Td>
                                  <Td>{planLabel(row.planTier)}</Td>
                                  <Td><StatusBadge tone={signal.tone} size="sm">{signal.label}</StatusBadge></Td>
                                  <Td align="right" className="font-mono">{Math.round(row.quotaPct)}%</Td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </DataTable>
                      </Frame>
                    ) : (
                      <EmptyState compact icon={Users} title="No workspace needs watching" description="Workspaces with an overdue payment, a cancellation or a nearly used-up clip limit show here." />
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
                    <Panel as="h3" title="Revenue and sign-ups" meta="per day · US dollar payments">
                      {hasMoneyOrSignups ? (
                        <>
                          <ChartKey items={[{ label: 'Revenue', color: CHART.good }, { label: 'Sign-ups', color: CHART.ink }]} />
                          <div className="h-64 px-2 pb-2 pt-3">
                            <ResponsiveContainer width="100%" height="100%">
                              <ComposedChart data={data.series} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
                                <CartesianGrid stroke={CHART.grid} vertical={false} />
                                <XAxis dataKey="date" tickFormatter={dayLabel} tick={CHART.axis} interval={interval} tickLine={false} axisLine={false} />
                                {/* At least $0 to $10, so days without payments don't stretch the axis to fractions of a cent. */}
                                <YAxis yAxisId="money" domain={[0, (max: number) => Math.max(max, 1000)]} allowDecimals={false} tickFormatter={(v: number) => formatMoney(v)} tick={CHART.axis} width={56} tickLine={false} axisLine={false} />
                                <YAxis yAxisId="people" orientation="right" allowDecimals={false} tick={CHART.axis} width={32} tickLine={false} axisLine={false} />
                                <Tooltip
                                  {...CHART.tooltip}
                                  labelFormatter={(label) => dayLabel(String(label))}
                                  formatter={(value, name) => (name === 'Revenue' ? [formatMoney(Number(value)), name] : [formatNumber(Number(value)), name])}
                                />
                                <Bar yAxisId="money" dataKey="revenueCents" name="Revenue" fill={CHART.good} fillOpacity={0.7} radius={[2, 2, 0, 0]} maxBarSize={22} />
                                <Line yAxisId="people" dataKey="signups" name="Sign-ups" stroke={CHART.ink} strokeWidth={1.5} dot={false} type="monotone" />
                              </ComposedChart>
                            </ResponsiveContainer>
                          </div>
                        </>
                      ) : (
                        <EmptyState
                          compact
                          icon={BarChart3}
                          title="No payments or sign-ups in this period"
                          description={data.revenue.paymentsConfigured ? 'Try a longer period.' : 'Dodo Payments is not connected yet, so no real payments arrive.'}
                          action={data.revenue.paymentsConfigured ? undefined : { label: 'Connect Dodo Payments', href: '/admin/integrations' }}
                          className="m-4"
                        />
                      )}
                    </Panel>

                    <Panel as="h3" title="Clips made and failed" meta="per day">
                      {hasClips ? (
                        <>
                          <ChartKey items={[{ label: 'Made', color: CHART.ink }, { label: 'Failed', color: CHART.bad }]} />
                          <div className="h-52 px-2 pb-2 pt-3">
                            <ResponsiveContainer width="100%" height="100%">
                              <AreaChart data={data.series} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
                                <CartesianGrid stroke={CHART.grid} vertical={false} />
                                <XAxis dataKey="date" tickFormatter={dayLabel} tick={CHART.axis} interval={interval} tickLine={false} axisLine={false} />
                                <YAxis allowDecimals={false} tick={CHART.axis} width={40} tickLine={false} axisLine={false} />
                                <Tooltip {...CHART.tooltip} labelFormatter={(label) => dayLabel(String(label))} />
                                <Area dataKey="clips" name="Made" stroke={CHART.ink} fill={CHART.ink} fillOpacity={0.08} strokeWidth={1.5} type="monotone" />
                                <Area dataKey="failed" name="Failed" stroke={CHART.bad} fill={CHART.bad} fillOpacity={0.12} strokeWidth={1.5} type="monotone" />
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
