'use client';

import React, { Suspense, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { BarChart3, CreditCard, Globe2, MousePointerClick, Repeat, Scissors, Send, UserMinus, UserPlus } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  AdminPage, BarList, CHART, ChartKey, DataBoundary, DataTable, EmptyState, Frame, LoadingPanel, LoadingSheet, Panel, RefreshControl,
  Section, Segmented, Td, Th, useAdminData,
} from '@/components/admin/console/kit';
import { NOT_APPLICABLE, countryName, dayLabel, formatDate, formatMoney, formatMoneyList, formatNumber, formatUsd } from '@/components/admin/console/format';
import { FunnelFigure, Ring, TrendArea } from '@/components/admin/console/figures';
import {
  ActiveChart, CohortGrid, CustomerBridge, FailureReasons, GrowthStats, RecordingsChart, QuietCustomers, RevenueStats, ServiceStats, UpgradeReady,
  UsageFigures, UsageStats, type Kpis,
} from '@/components/admin/console/kpis';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { planLabel } from '@/components/admin/admin-labels';
import { JourneyPanel, type Journey } from '@/components/admin/console/journey';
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
  given?: number;
}
interface AnalyticsData {
  range: { days: number; from: string; to: string };
  journey?: Journey;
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
    medianHoursToFirstClip: number | null;
  };
  cancelReasons?: Array<{ reason: string; count: number }>;
  cancelNotes?: Array<{ date: string; planTier: string | null; reason: string; note: string }>;
}

// Shapes from GET /api/v1/admin/retention (apps/api/src/services/retention-metrics.ts).
interface RetentionVariant {
  variant: string;
  signups: number;
  activated: number;
  activationRate: number | null;
  minutesToPreview: { median: number | null; p90: number | null; samples: number };
  firstClipUsed: number;
  firstClipUsedRate: number | null;
  monitoringOptIn: number;
  monitoringOptInRate: number | null;
  nextStreamEligible: number;
  nextStreamRetained: number;
  nextStreamRate: number | null;
  weekFour: Array<{ cohort: string; segment: 'CREATOR' | 'TEAM'; eligible: number; retained: number; rate: number | null }>;
}
interface RetentionData { days: number; variants: RetentionVariant[] }

type Range = 7 | 30 | 90 | 365;
const RANGES: Array<{ value: Range; label: string }> = [
  { value: 7, label: '7 days' },
  { value: 30, label: '30 days' },
  { value: 90, label: '90 days' },
  { value: 365, label: '1 year' },
];

/** One question per view, so a page answers it without the other three in the way. */
const VIEWS = [
  { value: 'growth', label: 'Growth' },
  { value: 'revenue', label: 'Revenue' },
  { value: 'usage', label: 'Usage' },
  { value: 'service', label: 'Service' },
] as const;
type View = (typeof VIEWS)[number]['value'];
const isView = (value: string | null): value is View => VIEWS.some((v) => v.value === value);

const CHART_HEIGHT = 220;

/** "PRICING_VIEWED", "pricing_viewed" or "pricingViewed" as "Pricing viewed". */
const EVENT_LABEL: Record<string, string> = { '/': 'Opened the home page', register: 'Opened sign-up', login: 'Opened sign-in', pricing: 'Opened pricing' };

function plainEvent(value: string) {
  const known = EVENT_LABEL[value] ?? EVENT_LABEL[value.replace(/^\//, '')];
  if (known) return known;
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

function UsageBar({ used, limit, pct }: { used: number; limit: number; pct: number }) {
  if (limit <= 0) return <span className="font-mono text-xs text-muted-foreground">No limit set</span>;
  const width = Math.min(100, pct);
  const color = pct >= 90 ? CHART.bad : pct >= 70 ? CHART.warn : CHART.soft;
  return (
    <div className="flex min-w-[10rem] items-center gap-2.5">
      <span aria-hidden className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
        <span className="block h-full rounded-full" style={{ width: `${width}%`, background: color }} />
      </span>
      <span className="whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">
        {formatNumber(used)} of {formatNumber(limit)} · {pct}%
      </span>
    </div>
  );
}

/** The loaded page's sections with placeholders in them. */
function AnalyticsLoading() {
  return (
    <>
      <LoadingSheet count={4} />
      <div className="grid gap-6 lg:grid-cols-2">
        <LoadingPanel label="Loading charts" rows={7} />
        <LoadingPanel label="Loading charts" rows={7} />
      </div>
    </>
  );
}

// useSearchParams needs a Suspense boundary so the page can still be prerendered.
export default function AdminAnalyticsPage() {
  return <Suspense fallback={null}><Analytics /></Suspense>;
}

function Analytics() {
  const params = useSearchParams();
  const asked = params.get('view');
  const view: View = isView(asked) ? asked : 'growth';
  const [days, setDays] = useState<Range>(30);
  const state = useAdminData<AnalyticsData>(`/api/v1/admin/console/analytics?days=${days}`);
  const kpis = useAdminData<Kpis>(`/api/v1/admin/console/kpis?days=${days}`);
  const rangeLabel = RANGES.find((r) => r.value === days)?.label ?? `${days} days`;
  const period = `Last ${rangeLabel}`;
  // The view lives in the link, so a figure on Overview can open the view that explains it.
  const show = (next: string) => window.history.replaceState(null, '', `?view=${next}`);

  return (
    <AdminPage
      title="Analytics"
      description="Counted from what the app recorded. Some steps were only recorded from the day they were added."
      actions={(
        <>
          <Segmented label="Period" value={days} options={RANGES} onChange={setDays} />
          <RefreshControl
            updatedAt={state.updatedAt}
            refreshing={state.refreshing || kpis.refreshing}
            onRefresh={() => { void state.reload(); void kpis.reload(); }}
          />
        </>
      )}
    >
      <Tabs value={view} onValueChange={show}>
        <TabsList aria-label="Analytics views" className="flex w-full justify-start gap-1 overflow-x-auto overflow-y-hidden rounded-none border-0 border-b border-border bg-transparent p-0">
          {VIEWS.map((v) => (
            <TabsTrigger
              key={v.value}
              value={v.value}
              className="-mb-px min-h-11 rounded-none border-b-2 border-transparent px-3 text-sm data-[state=active]:border-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none"
            >
              {v.label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={view} className="mt-6 space-y-10">
          <DataBoundary state={state} loading={<AnalyticsLoading />}>
            {(data) => (
              <DataBoundary state={kpis} loading={<AnalyticsLoading />}>
                {(k) => {
                  if (view === 'revenue') return <RevenueView data={data} kpis={k} period={period} />;
                  if (view === 'usage') return <UsageView kpis={k} days={days} period={period} />;
                  if (view === 'service') return <ServiceView data={data} kpis={k} period={period} />;
                  return <GrowthView data={data} kpis={k} period={period} />;
                }}
              </DataBoundary>
            )}
          </DataBoundary>
        </TabsContent>
      </Tabs>
    </AdminPage>
  );
}

interface ViewProps { data: AnalyticsData; kpis: Kpis; period: string }

/** Who arrives, and how far they get. */
function GrowthView({ data, kpis, period }: ViewProps) {
  const { totals, series } = data;
  const noPeople = allZero(series, ['signups', 'activeUsers']);
  return (
    <>
      <GrowthStats kpis={kpis} signups={totals.signups} signedIn={totals.activeUsers} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel as="h3" title="Sign-ups and sign-ins" meta={period}>
          {noPeople ? (
            <ChartEmpty icon={UserPlus} title="No sign-ups or sign-ins yet" description="New accounts and people signing in show here day by day." />
          ) : (
            <>
              <ChartKey items={[{ label: 'Sign-ups', color: CHART.ink }, { label: 'People signing in', color: CHART.soft, dashed: true }]} />
              <div className="px-2 pb-3 pt-2">
                <ResponsiveContainer width="100%" height={CHART_HEIGHT}>
                  <LineChart data={series} margin={{ top: 4, right: 28, left: 0, bottom: 0 }}>
                    <DayAxes />
                    <Tooltip {...tooltipProps} cursor={{ stroke: CHART.grid }} />
                    <Line isAnimationActive={false} type="linear" dataKey="signups" name="Sign-ups" stroke={CHART.ink} strokeWidth={1.75} dot={false} />
                    <Line isAnimationActive={false} type="linear" dataKey="activeUsers" name="People signing in" stroke={CHART.soft} strokeWidth={1.5} strokeDasharray="4 3" dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </>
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
      </div>
      <UpgradeReady kpis={kpis} />
      <JourneyPanel journey={data.journey} period={period} />
      <ActivationPanel activation={data.activation} period={period} />
      <Panel title="Funnel events" meta={period}>
        {data.funnel.length === 0 ? (
          <ChartEmpty icon={MousePointerClick} title="No funnel events yet" description="Steps such as visiting pricing or starting checkout show here when they happen." />
        ) : (
          <BarList
            label="Funnel events"
            rows={data.funnel.map((row) => ({ key: row.eventName, label: plainEvent(row.eventName), value: row.count }))}
          />
        )}
      </Panel>
    </>
  );
}

/** What comes in, from whom, and why it stops. */
function RevenueView({ data, kpis, period }: ViewProps) {
  const noRevenue = allZero(data.series, ['revenueCents']);
  const anyPlans = data.plans.some((plan) => plan.workspaces > 0);
  const { series } = data;
  return (
    <>
      <RevenueStats kpis={kpis} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel as="h3" title="Money collected" meta={`${formatMoneyList(data.totals.revenue)} after refunds · ${period.toLowerCase()} · line shows US dollars`}>
          {noRevenue ? (
            <ChartEmpty
              icon={CreditCard}
              title="No payments in this period"
              description="Each payment shows here once a customer pays."
            />
          ) : <TrendArea data={series} field="revenueCents" name="Collected" money running color={CHART.good} />}
        </Panel>
        <CustomerBridge kpis={kpis} period={period} />
        <Panel as="h3" title="Where the money comes from" meta={`US dollar payments by plan · ${period.toLowerCase()}`}>
          {data.revenueByPlan.length === 0 ? (
            <ChartEmpty icon={CreditCard} title="No payments in this period" description="Payments per plan show here once customers pay." />
          ) : (
            <Ring
              label="Revenue by plan"
              total={formatMoney(data.revenueByPlan.reduce((sum, row) => sum + row.cents, 0))}
              unit="collected"
              parts={data.revenueByPlan.map((row) => ({ key: row.tier, label: planLabel(row.tier), value: row.cents, display: formatMoney(row.cents, 'USD') }))}
            />
          )}
        </Panel>
        <Panel as="h3" title="Workspaces by plan" meta="All workspaces today">
          <Ring
            label="Workspaces by plan"
            total={formatNumber(data.plans.reduce((sum, plan) => sum + plan.workspaces, 0))}
            unit="workspaces"
            parts={data.plans.map((plan) => ({ key: plan.tier, label: plan.name || planLabel(plan.tier), value: plan.workspaces }))}
          />
        </Panel>
      </div>
      <Section title="Plan use" count={anyPlans ? formatNumber(data.plans.length) : undefined} description="All workspaces today. Paying means a running subscription; monthly value is what those bring in at list price.">
      <Frame>
        {!anyPlans ? (
          <ChartEmpty icon={BarChart3} title="No workspaces yet" description="Each plan's workspaces and clip use show here once people sign up." />
        ) : (
          <DataTable label="Plan mix">
            <thead>
              <tr>
                <Th>Plan</Th>
                <Th align="right">Workspaces</Th>
                <Th align="right">Paying</Th>
                <Th align="right">Given</Th>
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
                  <Td align="right" className="font-mono text-[13px]">{formatNumber(plan.given ?? 0)}</Td>
                  <Td align="right" className="font-mono text-[13px]">{formatUsd(plan.mrrUsd)}</Td>
                  <Td><UsageBar used={plan.clipsUsed} limit={plan.clipLimit} pct={plan.usagePct} /></Td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Frame>
      </Section>
      <CancelPanel reasons={data.cancelReasons} notes={data.cancelNotes} period={period} />
    </>
  );
}

/** Whether people keep using it. */
function UsageView({ kpis, days, period }: { kpis: Kpis; days: Range; period: string }) {
  return (
    <>
      <UsageStats kpis={kpis} />
      <ActiveChart kpis={kpis} period={period} />
      <UsageFigures kpis={kpis} />
      <CohortGrid kpis={kpis} />
      <QuietCustomers kpis={kpis} />
      <RetentionPanel days={days} period={period} />
    </>
  );
}

/** How well and how fast it works for them. */
function ServiceView({ data, kpis, period }: ViewProps) {
  const { series } = data;
  const noClips = allZero(series, ['clips', 'failed']);
  const noPosts = allZero(series, ['posts']);
  return (
    <>
      <ServiceStats kpis={kpis} />
      <div className="grid gap-6 lg:grid-cols-2">
        <RecordingsChart kpis={kpis} period={period} />
        <Panel as="h3" title="Clips made and failed" meta={period}>
          {noClips ? (
            <ChartEmpty icon={Scissors} title="No clips in this period" description="Finished and failed clips show here once a worker starts making them." />
          ) : (
            <>
              <ChartKey items={[{ label: 'Made', color: CHART.soft }, { label: 'Failed', color: CHART.bad }]} />
              <div className="px-2 pb-3 pt-2">
                <ResponsiveContainer width="100%" height={CHART_HEIGHT}>
                  <BarChart data={series} margin={{ top: 4, right: 28, left: 0, bottom: 0 }}>
                    <DayAxes />
                    <Tooltip {...tooltipProps} />
                    <Bar isAnimationActive={false} dataKey="clips" name="Made" stackId="clips" fill={CHART.soft} maxBarSize={18} />
                    <Bar isAnimationActive={false} dataKey="failed" name="Failed" stackId="clips" fill={CHART.bad} radius={[2, 2, 0, 0]} maxBarSize={18} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </>
          )}
        </Panel>
        <Panel as="h3" title="Posts published" meta={period}>
          {noPosts ? (
            <ChartEmpty icon={Send} title="No posts published in this period" description="Posts sent to social accounts show here day by day." />
          ) : <TrendArea data={series} field="posts" name="Posts" />}
        </Panel>
      </div>
      <FailureReasons kpis={kpis} />
    </>
  );
}

/** How far the workspaces created in the period got toward using their first clip, as a share of those that signed up. */
function ActivationPanel({ activation, period }: { activation: AnalyticsData['activation']; period: string }) {
  if (!activation) return null;
  const base = activation.steps[0]?.workspaces ?? 0;
  const median = activation.medianHoursToFirstClip;
  const meta = `Workspaces created · ${period.toLowerCase()}${median !== null ? ` · median ${median} h to the first finished clip` : ''}`;
  return (
    <Section title="Activation" description={meta}>
    <Frame>
      {base === 0 ? (
        <ChartEmpty icon={UserPlus} title="No new workspaces in this period" description="Each step toward using a first clip shows here once people sign up." />
      ) : (
        <FunnelFigure label="Activation" steps={activation.steps.map((row) => ({ step: row.step, count: row.workspaces }))} />
      )}
    </Frame>
    </Section>
  );
}

/** A 0-1 share as a percentage with one decimal; n/a when there was nothing to measure. */
function percent(value: number | null) {
  return value === null ? NOT_APPLICABLE : `${Math.round(value * 1000) / 10}%`;
}

function minutes(value: number | null) {
  return value === null ? NOT_APPLICABLE : `${formatNumber(value)} min`;
}

const VARIANT_LABELS: Record<string, string> = {
  replay: 'Paste a replay first',
  channel: 'Channel first',
  unassigned: 'Not assigned',
};
const variantLabel = (variant: string) => VARIANT_LABELS[variant] ?? variant;

/**
 * Retention by onboarding variant, from GET /api/v1/admin/retention for the same period. Each measure counts only
 * workspaces old enough for it (a day for activation, a week after activation for first clip used, four weeks for
 * week four), so the most recent sign-ups do not pull the rates down.
 */
function RetentionPanel({ days, period }: { days: Range; period: string }) {
  const state = useAdminData<RetentionData>(`/api/v1/admin/retention?days=${days}`);
  return (
    <Section title="Retention by onboarding" description={`Workspaces created · ${period.toLowerCase()} · by onboarding variant · each measure counts only workspaces old enough for it`}>
      <DataBoundary state={state} loading={<LoadingPanel label="Loading retention" rows={4} />}>
        {(data) => <RetentionTables variants={data.variants} />}
      </DataBoundary>
    </Section>
  );
}

function RetentionTables({ variants }: { variants: RetentionVariant[] }) {
  if (variants.every((v) => v.signups === 0)) {
    return (
      <Frame>
        <ChartEmpty icon={Repeat} title="No workspaces a day old in this period" description="Activation, first clip used and next-stream retention show here a day after people sign up." />
      </Frame>
    );
  }
  const weekFour = variants.flatMap((v) => v.weekFour.map((row) => ({ ...row, variant: v.variant })))
    .sort((a, b) => a.cohort.localeCompare(b.cohort) || a.variant.localeCompare(b.variant) || a.segment.localeCompare(b.segment));
  return (
    <div className="space-y-4">
      <Frame>
        <DataTable label="Retention by onboarding variant">
          <thead>
            <tr>
              <Th>Onboarding</Th>
              <Th align="right">Sign-ups</Th>
              <Th align="right">Played a clip in 24 h</Th>
              <Th align="right">Median to first clip</Th>
              <Th align="right">90th percentile</Th>
              <Th align="right">First clip used</Th>
              <Th align="right">Auto-clip on</Th>
              <Th align="right">Next stream used</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {variants.map((v) => (
              <tr key={v.variant}>
                <Td className="font-medium">{variantLabel(v.variant)}</Td>
                <Td align="right" className="font-mono text-[13px]">{formatNumber(v.signups)}</Td>
                <Td align="right" className="font-mono text-[13px]">{percent(v.activationRate)}</Td>
                <Td align="right" className="font-mono text-[13px]">{minutes(v.minutesToPreview.median)}</Td>
                <Td align="right" className="font-mono text-[13px]">{minutes(v.minutesToPreview.p90)}</Td>
                <Td align="right" className="font-mono text-[13px]">{percent(v.firstClipUsedRate)}</Td>
                <Td align="right" className="font-mono text-[13px]">{percent(v.monitoringOptInRate)}</Td>
                <Td align="right" className="font-mono text-[13px]">{percent(v.nextStreamRate)}</Td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      </Frame>
      <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground">
        Played a clip in 24 h: of sign-ups. Time to first clip: from pasting a replay to its first playable clip. First clip used:
        downloaded or published within 7 days, of those who played one. Auto-clip on and next stream used: of those who played one;
        next stream counts only workspaces whose watched channel brought another recording with clips.
      </p>
      <Frame>
        {weekFour.length === 0 ? (
          <ChartEmpty icon={Repeat} title="No sign-up week is four weeks old yet" description="Week-four retention shows here for each sign-up week once it is 28 days old." />
        ) : (
          <DataTable label="Week-four retention" compact>
            <thead>
              <tr>
                <Th>Sign-up week</Th>
                <Th>Onboarding</Th>
                <Th>Who</Th>
                <Th align="right">Workspaces</Th>
                <Th align="right">Active in week four</Th>
                <Th align="right">Rate</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {weekFour.map((row) => (
                <tr key={`${row.cohort}|${row.variant}|${row.segment}`}>
                  <Td className="font-mono text-[13px]">{row.cohort}</Td>
                  <Td>{variantLabel(row.variant)}</Td>
                  <Td>{row.segment === 'TEAM' ? 'Teams' : 'Creators'}</Td>
                  <Td align="right" className="font-mono text-[13px]">{formatNumber(row.eligible)}</Td>
                  <Td align="right" className="font-mono text-[13px]">{formatNumber(row.retained)}</Td>
                  <Td align="right" className="font-mono text-[13px]">{percent(row.rate)}</Td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Frame>
    </div>
  );
}

const CANCEL_REASON_LABELS: Record<string, string> = {
  TOO_EXPENSIVE: 'Too expensive',
  NOT_ENOUGH_CLIPS: 'Not enough clips',
  MISSING_FEATURE: 'Missing a feature',
  SWITCHING_TOOL: 'Switching to another tool',
  OTHER: 'Other',
  NONE: 'No reason given',
};

/** The reasons people pick when they cancel, and the latest notes they wrote. */
function CancelPanel({ reasons, notes, period }: { reasons: AnalyticsData['cancelReasons']; notes: AnalyticsData['cancelNotes']; period: string }) {
  if (!reasons) return null;
  const total = reasons.reduce((sum, row) => sum + row.count, 0);
  return (
    <Section title="Why people cancel" count={total ? formatNumber(total) : undefined} description={`Cancellations asked for · ${period.toLowerCase()}`}>
      {total === 0 ? (
        <Frame>
          <ChartEmpty icon={UserMinus} title="No cancellations in this period" description="The reason people pick when they cancel, and any note they leave, shows here." />
        </Frame>
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          <Panel as="h3" title="Reasons" meta={period}>
            <BarList
              label="Cancel reasons"
              rows={reasons.map((row) => ({ key: row.reason, label: CANCEL_REASON_LABELS[row.reason] ?? plainEvent(row.reason), value: row.count }))}
            />
          </Panel>
          <Panel as="h3" title="Latest notes" meta="Newest first · up to 10">
            {!notes || notes.length === 0 ? (
              <p className="px-4 py-6 text-sm text-muted-foreground">No one left a note in this period.</p>
            ) : (
              <ul aria-label="Cancel notes" className="divide-y divide-border">
                {notes.map((row) => (
                  <li key={`${row.date}-${row.note.slice(0, 24)}`} className="px-4 py-3 text-sm">
                    <p className="whitespace-pre-line break-words">{row.note}</p>
                    <p className="mt-1 font-mono text-xs text-muted-foreground">
                      {formatDate(row.date)} · {row.planTier ? planLabel(row.planTier) : 'Plan not recorded'} · {CANCEL_REASON_LABELS[row.reason] ?? plainEvent(row.reason)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      )}
    </Section>
  );
}
