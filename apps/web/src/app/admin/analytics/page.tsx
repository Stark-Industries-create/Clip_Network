'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { BarChart3, CreditCard, Globe2, MousePointerClick, Scissors, Send, UserPlus } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  AdminPage, CHART, ChartKey, DataBoundary, DataTable, EmptyState, Frame, LoadingPanel, LoadingSheet, Panel, RefreshControl,
  Section, Segmented, StatStrip, Td, Th, toStats, useAdminData,
} from '@/components/admin/console/kit';
import { countryName, dayLabel, formatMoney, formatMoneyList, formatNumber, formatUsd } from '@/components/admin/console/format';
import { planLabel } from '@/components/admin/admin-labels';
import { humanize } from '@/lib/humanize';

// Shapes from GET /api/v1/admin/console/analytics (apps/api/src/admin-console-routes.ts).
interface DayPoint {
  date: string;
  signups: number;
  activeUsers: number;
  revenueCents: number;
  clips: number;
  failed: number;
  posts: number;
}
interface PlanRow {
  tier: string;
  name: string;
  workspaces: number;
  active: number;
  mrrUsd: number;
  clipsUsed: number;
  clipLimit: number;
  usagePct: number;
}
interface AnalyticsData {
  range: { days: number; from: string; to: string };
  series: DayPoint[];
  totals: {
    signups: number;
    revenue: Array<{ currency: string; cents: number }>;
    clips: number;
    failed: number;
    posts: number;
    clipMinutes: number;
    activeUsers: number;
  };
  plans: PlanRow[];
  revenueByPlan: Array<{ tier: string; cents: number }>;
  funnel: Array<{ eventName: string; count: number }>;
  signupCountries: Array<{ code: string; count: number }>;
  activation?: {
    steps: Array<{ step: string; workspaces: number }>;
    medianHoursToFirstApprovedClip: number | null;
  };
}

type Range = 7 | 30 | 90 | 365;
const RANGES: Array<{ value: Range; label: string }> = [
  { value: 7, label: '7 days' },
  { value: 30, label: '30 days' },
  { value: 90, label: '90 days' },
  { value: 365, label: '1 year' },
];

const CHART_HEIGHT = 220;

/** "PRICING_VIEWED", "pricing_viewed" or "pricingViewed" as "Pricing viewed". */
function plainEvent(value: string) {
  if (/^[A-Za-z0-9_]+$/.test(value) && value.includes('_')) return humanize(value.toUpperCase());
  if (/^[A-Z0-9]+$/.test(value)) return humanize(value);
  const spaced = value.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** True when every listed value is 0 across the series: show an empty state rather than a flat line. */
function allZero(series: DayPoint[], keys: Array<keyof Omit<DayPoint, 'date'>>) {
  return series.every((point) => keys.every((key) => point[key] === 0));
}

function ChartEmpty({ icon, title, description, action }: { icon: LucideIcon; title: string; description: string; action?: { label: string; href: string } }) {
  return <EmptyState compact icon={icon} title={title} description={description} action={action} className="m-4" />;
}

/** Shared axes for the daily charts: thin ticks so a year of days stays readable. */
function DayAxes({ money = false }: { money?: boolean }) {
  return (
    <>
      <CartesianGrid stroke={CHART.grid} strokeDasharray="3 3" vertical={false} />
      <XAxis
        dataKey="date"
        tickFormatter={(value) => dayLabel(String(value))}
        tick={CHART.axis}
        tickLine={false}
        axisLine={{ stroke: CHART.grid }}
        interval="preserveStartEnd"
        minTickGap={32}
      />
      <YAxis
        tick={CHART.axis}
        tickLine={false}
        axisLine={false}
        width={money ? 56 : 40}
        allowDecimals={false}
        tickFormatter={money ? (value) => formatMoney(Number(value)) : undefined}
      />
    </>
  );
}

const tooltipProps = {
  contentStyle: CHART.tooltip.contentStyle,
  labelStyle: CHART.tooltip.labelStyle,
  itemStyle: CHART.tooltip.itemStyle,
  cursor: CHART.tooltip.cursor,
  labelFormatter: (label: unknown) => dayLabel(String(label)),
};

/** Horizontal bars as plain rows: label, bar, mono count. */
function BarList({ rows, label }: { rows: Array<{ key: string; label: string; value: number; display?: string }>; label: string }) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  return (
    <ul aria-label={label} className="divide-y divide-border">
      {rows.map((row) => (
        <li key={row.key} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 px-4 py-2 text-sm">
          <span className="truncate">{row.label}</span>
          <span aria-hidden className="h-1.5 overflow-hidden rounded-full bg-secondary">
            <span className="block h-full rounded-full" style={{ width: `${Math.max(2, (row.value / max) * 100)}%`, background: CHART.soft }} />
          </span>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{row.display ?? formatNumber(row.value)}</span>
        </li>
      ))}
    </ul>
  );
}

function UsageBar({ used, limit, pct }: { used: number; limit: number; pct: number }) {
  if (limit <= 0) return <span className="font-mono text-[11px] text-muted-foreground">No limit set</span>;
  const width = Math.min(100, pct);
  const color = pct >= 90 ? CHART.bad : pct >= 70 ? CHART.warn : CHART.soft;
  return (
    <div className="flex min-w-[10rem] items-center gap-2.5">
      <span aria-hidden className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
        <span className="block h-full rounded-full" style={{ width: `${width}%`, background: color }} />
      </span>
      <span className="whitespace-nowrap font-mono text-[11px] tabular-nums text-muted-foreground">
        {formatNumber(used)} of {formatNumber(limit)} · {pct}%
      </span>
    </div>
  );
}

/** The loaded page's sections with placeholders in them. */
function AnalyticsLoading() {
  return (
    <>
      <Section title="In this period">
        <div className="space-y-3"><LoadingSheet count={4} /><LoadingSheet count={4} /></div>
      </Section>
      <Section title="Day by day">
        <div className="grid gap-6 lg:grid-cols-2">
          <LoadingPanel label="Loading charts" />
          <LoadingPanel label="Loading charts" />
        </div>
      </Section>
      <Section title="Plan mix"><LoadingPanel label="Loading plans" rows={4} /></Section>
    </>
  );
}

export default function AdminAnalyticsPage() {
  const [days, setDays] = useState<Range>(90);
  const state = useAdminData<AnalyticsData>(`/api/v1/admin/console/analytics?days=${days}`);
  const rangeLabel = RANGES.find((r) => r.value === days)?.label ?? `${days} days`;

  return (
    <AdminPage
      title="Analytics"
      description="Revenue, sign-ups and clip making over time, from what the database has recorded."
      actions={(
        <>
          <Segmented label="Period" value={days} options={RANGES} onChange={setDays} />
          <RefreshControl updatedAt={state.updatedAt} refreshing={state.refreshing} onRefresh={() => void state.reload()} />
        </>
      )}
    >
      <DataBoundary state={state} loading={<AnalyticsLoading />}>
        {(data) => <AnalyticsBody data={data} rangeLabel={rangeLabel} />}
      </DataBoundary>
    </AdminPage>
  );
}

function AnalyticsBody({ data, rangeLabel }: { data: AnalyticsData; rangeLabel: string }) {
  const { totals, series } = data;
  const period = `Last ${rangeLabel}`;
  const noRevenue = allZero(series, ['revenueCents']);
  const noPeople = allZero(series, ['signups', 'activeUsers']);
  const noClips = allZero(series, ['clips', 'failed']);
  const noPosts = allZero(series, ['posts']);
  const anyPlans = data.plans.some((plan) => plan.workspaces > 0);

  return (
    <>
      <Section title="In this period">
        <div className="space-y-3">
          <StatStrip
            stats={toStats([
              {
                label: 'Revenue',
                value: formatMoneyList(totals.revenue),
                note: totals.revenue.length ? 'Paid minus refunds' : 'No payments recorded',
              },
              { label: 'Sign-ups', value: formatNumber(totals.signups), note: 'New accounts' },
              { label: 'People who signed in', value: formatNumber(totals.activeUsers), note: 'At least once' },
              { label: 'Clips made', value: formatNumber(totals.clips), note: 'Finished clips' },
            ])}
          />
          <StatStrip
            stats={toStats([
              { label: 'Clip minutes', value: `${formatNumber(totals.clipMinutes)} min`, note: 'Length of finished clips' },
              {
                label: 'Failed clips',
                value: formatNumber(totals.failed),
                note: 'Failed or took too long',
                tone: totals.failed > 0 ? 'danger' : 'default',
                href: '/admin/operations',
              },
              { label: 'Posts published', value: formatNumber(totals.posts), note: 'Including practice posts' },
              { label: 'Period', value: rangeLabel, note: `${dayLabel(data.range.from.slice(0, 10))} to ${dayLabel(data.range.to.slice(0, 10))}` },
            ])}
          />
        </div>
      </Section>

      <Section title="Day by day">
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel as="h3" title="Revenue per day" meta="US dollar payments">
          {noRevenue ? (
            <ChartEmpty
              icon={CreditCard}
              title="No payments in this period"
              description="Payments show here once Dodo Payments is connected and customers pay. Nothing is estimated."
              action={{ label: 'Open connected services', href: '/admin/integrations' }}
            />
          ) : (
            <div className="px-2 pb-3 pt-4">
              <ResponsiveContainer width="100%" height={CHART_HEIGHT}>
                <BarChart data={series} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                  <DayAxes money />
                  <Tooltip {...tooltipProps} formatter={(value) => [formatMoney(Number(value)), 'Revenue']} />
                  <Bar dataKey="revenueCents" name="Revenue" fill={CHART.good} radius={[2, 2, 0, 0]} maxBarSize={18} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>

        <Panel as="h3" title="Sign-ups and sign-ins" meta={period}>
          {noPeople ? (
            <ChartEmpty icon={UserPlus} title="No sign-ups or sign-ins yet" description="New accounts and people signing in show here day by day." />
          ) : (
            <>
              <ChartKey items={[{ label: 'Sign-ups', color: CHART.ink }, { label: 'People signing in', color: CHART.soft, dashed: true }]} />
              <div className="px-2 pb-3 pt-2">
                <ResponsiveContainer width="100%" height={CHART_HEIGHT}>
                  <LineChart data={series} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                    <DayAxes />
                    <Tooltip {...tooltipProps} cursor={{ stroke: CHART.grid }} />
                    <Line type="monotone" dataKey="signups" name="Sign-ups" stroke={CHART.ink} strokeWidth={1.75} dot={false} />
                    <Line type="monotone" dataKey="activeUsers" name="People signing in" stroke={CHART.soft} strokeWidth={1.5} strokeDasharray="4 3" dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </>
          )}
        </Panel>

        <Panel as="h3" title="Clips made and failed" meta={period}>
          {noClips ? (
            <ChartEmpty icon={Scissors} title="No clips in this period" description="Finished and failed clips show here once a worker starts making them." />
          ) : (
            <>
              <ChartKey items={[{ label: 'Made', color: CHART.soft }, { label: 'Failed', color: CHART.bad }]} />
              <div className="px-2 pb-3 pt-2">
                <ResponsiveContainer width="100%" height={CHART_HEIGHT}>
                  <BarChart data={series} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                    <DayAxes />
                    <Tooltip {...tooltipProps} />
                    <Bar dataKey="clips" name="Made" stackId="clips" fill={CHART.soft} maxBarSize={18} />
                    <Bar dataKey="failed" name="Failed" stackId="clips" fill={CHART.bad} radius={[2, 2, 0, 0]} maxBarSize={18} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </>
          )}
        </Panel>

        <Panel as="h3" title="Posts published" meta={period}>
          {noPosts ? (
            <ChartEmpty icon={Send} title="No posts published in this period" description="Posts sent to social accounts show here day by day." />
          ) : (
            <div className="px-2 pb-3 pt-4">
              <ResponsiveContainer width="100%" height={CHART_HEIGHT}>
                <BarChart data={series} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                  <DayAxes />
                  <Tooltip {...tooltipProps} />
                  <Bar dataKey="posts" name="Posts" fill={CHART.ink} radius={[2, 2, 0, 0]} maxBarSize={18} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>
      </div>
      </Section>

      <Section title="Plan mix" count={anyPlans ? formatNumber(data.plans.length) : undefined} description="All workspaces today · monthly value at list price">
      <Frame>
        {!anyPlans ? (
          <ChartEmpty icon={BarChart3} title="No workspaces yet" description="Each plan's workspaces and clip use show here once people sign up." />
        ) : (
          <DataTable label="Plan mix">
            <thead>
              <tr>
                <Th>Plan</Th>
                <Th align="right">Workspaces</Th>
                <Th align="right">Paid up</Th>
                <Th align="right">Monthly value</Th>
                <Th>Clips used this period</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {data.plans.map((plan) => (
                <tr key={plan.tier}>
                  <Td className="font-medium">{plan.name || planLabel(plan.tier)}</Td>
                  <Td align="right" className="font-mono text-[13px]">{formatNumber(plan.workspaces)}</Td>
                  <Td align="right" className="font-mono text-[13px]">{formatNumber(plan.active)}</Td>
                  <Td align="right" className="font-mono text-[13px]">{formatUsd(plan.mrrUsd)}</Td>
                  <Td><UsageBar used={plan.clipsUsed} limit={plan.clipLimit} pct={plan.usagePct} /></Td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Frame>
      </Section>

      <ActivationPanel activation={data.activation} period={period} />

      <Section title="Breakdowns">
      <div className="grid gap-6 lg:grid-cols-3">
        <Panel as="h3" title="Revenue by plan" meta={`US dollar payments · ${period.toLowerCase()}`}>
          {data.revenueByPlan.length === 0 ? (
            <ChartEmpty icon={CreditCard} title="No payments in this period" description="Paid invoices per plan show here once customers pay through Dodo Payments." />
          ) : (
            <BarList
              label="Revenue by plan"
              rows={data.revenueByPlan.map((row) => ({ key: row.tier, label: planLabel(row.tier), value: row.cents, display: formatMoney(row.cents, 'USD') }))}
            />
          )}
        </Panel>

        <Panel as="h3" title="Sign-up countries" meta={period}>
          {data.signupCountries.length === 0 ? (
            <div className="px-4 py-6 text-sm text-muted-foreground">
              <Globe2 aria-hidden className="mb-2 h-4 w-4" />
              <p>No locations recorded yet. Locations come from your CDN country header or a local IP range file; see{' '}
                <Link href="/admin/health" className="text-foreground underline underline-offset-2">System health</Link>.
              </p>
            </div>
          ) : (
            <BarList
              label="Sign-up countries"
              rows={data.signupCountries.map((row) => ({ key: row.code, label: countryName(row.code), value: row.count }))}
            />
          )}
        </Panel>

        <Panel as="h3" title="Funnel events" meta={period}>
          {data.funnel.length === 0 ? (
            <ChartEmpty icon={MousePointerClick} title="No funnel events yet" description="Steps such as visiting pricing or starting checkout show here when they happen." />
          ) : (
            <BarList
              label="Funnel events"
              rows={data.funnel.map((row) => ({ key: row.eventName, label: plainEvent(row.eventName), value: row.count }))}
            />
          )}
        </Panel>
      </div>
      </Section>
    </>
  );
}

/** How far the workspaces created in the period got toward their first post, as a share of those that signed up. */
function ActivationPanel({ activation, period }: { activation: AnalyticsData['activation']; period: string }) {
  if (!activation) return null;
  const base = activation.steps[0]?.workspaces ?? 0;
  const median = activation.medianHoursToFirstApprovedClip;
  const meta = `Workspaces created · ${period.toLowerCase()}${median !== null ? ` · median ${median} h to first approved clip` : ''}`;
  return (
    <Section title="Activation" description={meta}>
    <Frame>
      {base === 0 ? (
        <ChartEmpty icon={UserPlus} title="No new workspaces in this period" description="Each step toward a first post shows here once people sign up." />
      ) : (
        <DataTable label="Activation">
          <thead>
            <tr>
              <Th>Step</Th>
              <Th align="right">Workspaces</Th>
              <Th align="right">Of signed up</Th>
              <Th><span className="sr-only">Share</span></Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {activation.steps.map((row) => {
              const pct = Math.round((row.workspaces / base) * 100);
              return (
                <tr key={row.step}>
                  <Td className="font-medium">{row.step}</Td>
                  <Td align="right" className="font-mono text-[13px]">{formatNumber(row.workspaces)}</Td>
                  <Td align="right" className="font-mono text-[13px]">{pct}%</Td>
                  <Td className="w-1/2">
                    <span aria-hidden className="block h-1.5 overflow-hidden rounded-full bg-secondary">
                      <span className="block h-full rounded-full" style={{ width: `${Math.max(row.workspaces > 0 ? 2 : 0, pct)}%`, background: CHART.soft }} />
                    </span>
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </DataTable>
      )}
    </Frame>
    </Section>
  );
}
