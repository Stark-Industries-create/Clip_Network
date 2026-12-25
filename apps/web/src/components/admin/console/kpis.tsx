'use client';

import React from 'react';
import Link from 'next/link';
import { Activity, CheckCircle2, Clapperboard, Hourglass, Mail, Radio, Repeat, ScanSearch, Send, Users } from 'lucide-react';
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Button } from '@/components/ui/button';
import { Sparkline } from '@/components/ui/viz';
import { planLabel } from '@/components/admin/admin-labels';
import { Bridge, Dial, DotPlot, Flow, Ring, TrendArea } from './figures';
import {
  CHART, ChartKey, DataTable, EmptyState, EmptyValue, Frame, Panel, Section, StatStrip, Td, Th, toStats, type SpecItem,
} from './kit';
import { NOT_APPLICABLE, dayLabel, formatDuration, formatNumber, formatUsd, percentChange, timeAgo } from './format';

// The console's key figures: GET /api/v1/admin/console/kpis (apps/api/src/services/saas-kpis.ts). Shown on Overview
// (the eight that matter daily) and in full on Analytics.

export interface Kpis {
  range: { days: number; from: string; to: string };
  revenue: {
    billedMrrUsd: number; arrUsd: number; customers: number; grantedPlans: number; arpaUsd: number | null; paidSharePct: number | null;
    started: number; startedBefore: number; cancelled: number; cancelledBefore: number; churnPct: number | null; customersAtStart: number;
    lost: number; joined: number; customersNow: number; overdueMrrUsd: number;
    movement: { gainedUsd: number; lostUsd: number; gainedPerDollarLost: number | null };
    recovery: { failed: number; recovered: number; pct: number | null };
    paymentSuccessPct: number | null; failedPayments: number;
  };
  activation: { eligible: number; activated: number; pct: number | null; pctBefore: number | null };
  engagement: {
    active24h: number; active7d: number; active7dBefore: number | null; active30d: number; stickinessPct: number | null; totalWorkspaces: number;
    series: Array<{ date: string; active: number }>;
    cohorts: Array<{ week: string; workspaces: number; activePct: Array<number | null> }>;
    activeDays: Array<{ key: string; workspaces: number }>;
    adoption: Array<{ key: string; workspaces: number; pct: number | null }>;
  };
  accounts: {
    upgradeReady: { total: number; rows: Array<{ id: string; name: string; clipsUsed: number; clipLimit: number; lastActiveAt: string }> };
    quietCustomers: { total: number; rows: Array<{ id: string; name: string; planTier: string; lastActiveAt: string | null }> };
  };
  service: {
    clips: { made: number; failed: number; successPct: number | null; successPctBefore: number | null };
    posts: { out: number; failed: number; successPct: number | null; successPctBefore: number | null };
    firstClip: { median: number | null; p90: number | null; samples: number; withinHourPct: number | null; medianBefore: number | null };
    payingStart: { median: number | null; p90: number | null; samples: number; onTimePct: number | null; waiting: number; oldestWaitSec: number | null };
    recordings: {
      waiting: number; oldestWaitSec: number | null; found: number; checked: number; hoursChecked: number; speed: number | null;
      found24h: number; checked24h: number; trend: 'CLEAR' | 'SHRINKING' | 'STEADY' | 'GROWING'; days: number | null;
    };
    series: Array<{ date: string; found: number; checked: number }>;
    kept: { decided: number; kept: number; pct: number | null };
    failures: Array<{ kind: 'CLIP' | 'POST'; reason: string; count: number }>;
  };
  support: { open: number; oldestOpenAt: string | null };
}

const pctText = (value: number | null) => (value === null ? <EmptyValue>{NOT_APPLICABLE}</EmptyValue> : `${value}%`);
const waitText = (minutes: number | null) => (minutes === null ? <EmptyValue>{NOT_APPLICABLE}</EmptyValue> : formatDuration(minutes * 60));
/** A rate moves in points, not percent, so its comparison is the earlier value itself. */
const was = (before: number | null, otherwise: string) => (before === null ? otherwise : `${before}% the period before`);
/** Rates staff should look at. Below these something is failing for customers, not just varying. */
const rateTone = (pct: number | null): SpecItem['tone'] => (pct === null || pct >= 95 ? 'default' : pct >= 85 ? 'warning' : 'danger');

/** A figure with its trend beside it. */
export function WithTrend({ value, points, label }: { value: React.ReactNode; points: number[]; label: string }) {
  return (
    <span className="flex items-center justify-between gap-3">
      <span>{value}</span>
      {points.some((p) => p > 0) && <Sparkline points={points} label={label} tone="soft" className="h-6 max-w-20 flex-1" />}
    </span>
  );
}

/** Whether the recordings waiting are being worked off, in words. */
export function backlogNote(r: Kpis['service']['recordings']) {
  if (r.trend === 'CLEAR') return 'All checked';
  if (r.trend === 'SHRINKING') return `Clears in about ${r.days! < 1 ? 'a day' : `${Math.ceil(r.days!)} ${Math.ceil(r.days!) === 1 ? 'day' : 'days'}`}`;
  return r.trend === 'GROWING' ? 'Growing faster than checked' : 'Not getting shorter';
}

const churnStat = (r: Kpis['revenue']): SpecItem => ({
  label: 'Customers lost', value: pctText(r.churnPct),
  note: r.customersAtStart ? `${formatNumber(r.lost)} of ${formatNumber(r.customersAtStart)} at the start` : 'No customers at the start',
});
const clipSuccessStat = (s: Kpis['service']): SpecItem => ({
  label: 'Clips that worked', value: pctText(s.clips.successPct), tone: rateTone(s.clips.successPct),
  note: was(s.clips.successPctBefore, `${formatNumber(s.clips.failed)} failed`),
});
const firstClipStat = (s: Kpis['service']): SpecItem => ({
  label: 'Wait for first clip', value: waitText(s.firstClip.median),
  note: s.firstClip.samples ? `Typical · slowest 10% ${formatDuration((s.firstClip.p90 ?? 0) * 60)}` : 'No first clips yet',
});
/** A paying customer's recording should start within 15 minutes, nine times in ten. */
export const payingStartStat = (s: Kpis['service']): SpecItem => {
  const { median, onTimePct, samples, waiting, oldestWaitSec } = s.payingStart;
  const late = (onTimePct !== null && onTimePct < 90) || (oldestWaitSec ?? 0) >= 15 * 60;
  return {
    label: 'Wait to start, paying', value: waitText(median), tone: late ? 'warning' : 'default',
    note: waiting ? `${formatNumber(waiting)} waiting now`
      : samples ? `${onTimePct}% within 15 min` : 'None checked yet',
  };
};
const waitingStat = (s: Kpis['service']): SpecItem => ({
  label: 'Recordings waiting', value: formatNumber(s.recordings.waiting), tone: s.recordings.trend === 'GROWING' ? 'warning' : 'default', note: backlogNote(s.recordings),
});
const recurringStat = (r: Kpis['revenue']): SpecItem => ({
  label: 'Monthly recurring revenue', value: formatUsd(r.billedMrrUsd),
  note: `${formatNumber(r.customers)} ${r.customers === 1 ? 'customer' : 'customers'}${r.grantedPlans ? ` · ${formatNumber(r.grantedPlans)} more on a given plan` : ''}`,
});
const activeWeekStat = (e: Kpis['engagement']): SpecItem => ({
  label: 'Active this week', value: formatNumber(e.active7d), change: e.active7dBefore === null ? null : percentChange(e.active7d, e.active7dBefore), note: `· ${formatNumber(e.totalWorkspaces)} workspaces in all`,
});
const activatedStat = (a: Kpis['activation']): SpecItem => ({
  label: 'Played a clip on day one', value: pctText(a.pct),
  note: a.eligible ? was(a.pctBefore, `${formatNumber(a.activated)} of ${formatNumber(a.eligible)} new workspaces`) : 'No new workspaces a day old',
});

/** Signed-in people who had the app open in the last five minutes. Visitors who are not signed in are not counted. */
export interface OnlineCount { people: number; staff: number }
export const onlineStat = (o: OnlineCount): SpecItem => ({
  label: 'Online now', value: formatNumber(o.people), href: '/admin/users?status=ONLINE',
  note: o.staff ? `${formatNumber(o.staff)} of them staff` : 'Signed in, last 5 minutes',
});

/** Overview: how the business is doing, then how well the service works for customers. */
export function OverviewKpis({ kpis, signups, online }: { kpis: Kpis; signups: SpecItem; online?: OnlineCount }) {
  const { revenue, engagement, activation, service } = kpis;
  return (
    <>
      <Section title="Business" action={<MoreLink view="growth">Growth</MoreLink>}>
        <StatStrip
          stats={toStats([
            ...(online ? [onlineStat(online)] : []),
            { ...recurringStat(revenue), href: '/admin/analytics?view=revenue' },
            signups,
            { ...activatedStat(activation), href: '/admin/analytics?view=growth' },
            { ...activeWeekStat(engagement), value: <WithTrend value={formatNumber(engagement.active7d)} points={engagement.series.map((p) => p.active)} label="Workspaces active per day" />, href: '/admin/analytics?view=usage' },
          ])}
        />
      </Section>
      <Section title="Service" action={<MoreLink view="service">Service</MoreLink>}>
        <StatStrip
          stats={toStats([
            { ...waitingStat(service), href: '/admin/operations' },
            { ...firstClipStat(service), href: '/admin/analytics?view=service' },
            { ...clipSuccessStat(service), href: '/admin/analytics?view=service' },
            { label: 'Clips made', value: formatNumber(service.clips.made), note: `${formatNumber(service.posts.out)} posts published`, href: '/admin/analytics?view=service' },
          ])}
        />
      </Section>
    </>
  );
}

function MoreLink({ view, children }: { view: string; children: string }) {
  return (
    <Link href={`/admin/analytics?view=${view}`} aria-label={`${children} analytics`} className="inline-flex min-h-6 items-center text-xs text-muted-foreground hover:text-foreground">
      See details
    </Link>
  );
}

export function GrowthStats({ kpis, signups, signedIn }: { kpis: Kpis; signups: number; signedIn: number }) {
  return (
    <StatStrip
      stats={toStats([
        { label: 'Sign-ups', value: formatNumber(signups), note: 'New accounts' },
        activatedStat(kpis.activation),
        { label: 'New customers', value: formatNumber(kpis.revenue.started), note: `${formatNumber(kpis.revenue.startedBefore)} the period before` },
        { label: 'People who signed in', value: formatNumber(signedIn), note: 'At least once' },
      ])}
    />
  );
}

export function RevenueStats({ kpis }: { kpis: Kpis }) {
  const r = kpis.revenue;
  const { movement, recovery } = r;
  return (
    <div className="space-y-3">
      <StatStrip
        stats={toStats([
          recurringStat(r),
          { label: 'Yearly at this rate', value: formatUsd(r.arrUsd), note: '12 × monthly recurring' },
          { label: 'Per customer, monthly', value: r.arpaUsd === null ? <EmptyValue>{NOT_APPLICABLE}</EmptyValue> : formatUsd(r.arpaUsd), note: 'Average at list price' },
          { label: 'Workspaces that pay', value: pctText(r.paidSharePct), note: 'Of all workspaces' },
        ])}
      />
      <StatStrip
        stats={toStats([
          {
            label: 'Gained for every $1 lost', value: movement.gainedPerDollarLost === null ? <EmptyValue>{NOT_APPLICABLE}</EmptyValue> : `$${movement.gainedPerDollarLost.toFixed(2)}`,
            tone: movement.gainedPerDollarLost !== null && movement.gainedPerDollarLost < 1 ? 'danger' : 'default',
            note: `${formatUsd(movement.gainedUsd)} in · ${formatUsd(movement.lostUsd)} out a month`,
          },
          churnStat(r),
          { label: 'Overdue, a month', value: formatUsd(r.overdueMrrUsd), tone: r.overdueMrrUsd ? 'warning' : 'default', note: r.overdueMrrUsd ? 'Last payment failed' : 'Nobody is behind', href: '/admin/subscriptions' },
          { label: 'Failed payments recovered', value: pctText(recovery.pct), note: r.paymentSuccessPct === null ? 'No payments yet' : `${r.paymentSuccessPct}% of payments went through`, href: '/admin/subscriptions' },
        ])}
      />
    </div>
  );
}

const ADOPTION_LABELS: Record<string, string> = {
  WATCHING: 'Watch a channel', CONNECTED: 'Connected a social account', POSTING: 'Posted a clip',
  EDITING: 'Edited a clip', STYLES: 'Saved their own style', MEDIA: 'Uploaded media',
};
const DAYS_LABELS: Record<string, string> = { MOST: '12 days or more', WEEKLY: '4 to 11 days', FEW: '2 or 3 days', ONCE: 'One day' };

/** How often people come, and which parts of the product they use. */
export function UsageFigures({ kpis }: { kpis: Kpis }) {
  const { activeDays, adoption } = kpis.engagement;
  const active = activeDays.reduce((n, d) => n + d.workspaces, 0);
  const empty = <EmptyState compact icon={Activity} title="No activity in the last four weeks" description="Shows once people use their workspaces." className="m-4" />;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Panel title="How often they come" meta="Days active in the last 28">
        {active === 0 ? empty : (
          <Ring label="Days active in the last 28" total={formatNumber(active)} unit="active" parts={activeDays.map((d) => ({ key: d.key, label: DAYS_LABELS[d.key] ?? d.key, value: d.workspaces }))} />
        )}
      </Panel>
      <Panel title="What they use" meta="Share of workspaces active in the last 30 days">
        {active === 0 ? empty : (
          <DotPlot label="Parts of the product in use" rows={adoption.map((a) => ({ key: a.key, label: ADOPTION_LABELS[a.key] ?? a.key, pct: a.pct ?? 0, detail: formatNumber(a.workspaces) }))} />
        )}
      </Panel>
    </div>
  );
}

const workspaceHref = (name: string) => `/admin/workspaces?q=${encodeURIComponent(name)}`;
const nameLink = 'inline-flex min-h-6 items-center font-medium outline-none hover:underline focus-visible:rounded focus-visible:ring-2 focus-visible:ring-ring';

/** Free workspaces close to their limit and still active. Hidden when there are none. */
export function UpgradeReady({ kpis }: { kpis: Kpis }) {
  const { total, rows } = kpis.accounts.upgradeReady;
  if (!total) return null;
  return (
    <Section title="Ready for a paid plan" count={formatNumber(total)} description="Free workspaces that used 80% or more of their clips and were active in the last 14 days."
      action={<Button asChild size="sm" variant="outline"><Link href="/admin/email?audience=near-limit"><Mail aria-hidden className="h-4 w-4" />Email them</Link></Button>}
    >
      <Frame>
        <DataTable label="Ready for a paid plan" compact>
          <thead><tr><Th>Workspace</Th><Th align="right">Clips used</Th><Th align="right">Last active</Th></tr></thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => (
              <tr key={row.id}>
                <Td><Link href={workspaceHref(row.name)} className={nameLink}>{row.name}</Link></Td>
                <Td align="right" className="font-mono text-[13px]">{formatNumber(row.clipsUsed)} of {formatNumber(row.clipLimit)}</Td>
                <Td align="right" className="whitespace-nowrap text-muted-foreground">{timeAgo(row.lastActiveAt)}</Td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      </Frame>
    </Section>
  );
}

/** Paying workspaces nobody has used lately. Hidden when there are none. */
export function QuietCustomers({ kpis }: { kpis: Kpis }) {
  const { total, rows } = kpis.accounts.quietCustomers;
  if (!total) return null;
  return (
    <Section title="Paying, but gone quiet" count={formatNumber(total)} description="Customers with no activity for 14 days. Worth a message before they cancel.">
      <Frame>
        <DataTable label="Paying, but gone quiet" compact>
          <thead><tr><Th>Workspace</Th><Th>Plan</Th><Th align="right">Last active</Th></tr></thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => (
              <tr key={row.id}>
                <Td><Link href={workspaceHref(row.name)} className={nameLink}>{row.name}</Link></Td>
                <Td>{planLabel(row.planTier)}</Td>
                <Td align="right" className="whitespace-nowrap text-muted-foreground">{row.lastActiveAt ? timeAgo(row.lastActiveAt) : 'Not in ten weeks'}</Td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      </Frame>
    </Section>
  );
}

export function UsageStats({ kpis }: { kpis: Kpis }) {
  const e = kpis.engagement;
  return (
    <StatStrip
      stats={toStats([
        { label: 'Active, last 24 hours', value: formatNumber(e.active24h), note: 'Workspaces' },
        activeWeekStat(e),
        { label: 'Active, last 30 days', value: formatNumber(e.active30d), note: `of ${formatNumber(e.totalWorkspaces)} workspaces` },
        { label: 'Back on an average day', value: pctText(e.stickinessPct), note: 'Of the month’s active' },
      ])}
    />
  );
}

export function ServiceStats({ kpis }: { kpis: Kpis }) {
  const { service, support } = kpis;
  const { recordings: rec, clips, posts, kept } = service;
  return (
    <>
      <Panel title="From recording to post" meta={`In this period · ${formatNumber(rec.hoursChecked)} hours of recordings checked`}>
        <Flow
          label="From recording to post"
          steps={[
            { key: 'found', label: 'Recordings found', value: formatNumber(rec.found), detail: `${formatNumber(rec.found24h)} in 24 hours`, icon: Radio },
            { key: 'waiting', label: 'Waiting now', value: formatNumber(rec.waiting), detail: backlogNote(rec), icon: Hourglass, tone: rec.trend === 'GROWING' ? 'warning' : 'default' },
            { key: 'checked', label: 'Checked', value: formatNumber(rec.checked), detail: `${formatNumber(rec.checked24h)} in 24 hours`, icon: ScanSearch },
            { key: 'clips', label: 'Clips made', value: formatNumber(clips.made), detail: `${formatNumber(clips.failed)} failed`, icon: Clapperboard },
            { key: 'posts', label: 'Posts published', value: formatNumber(posts.out), detail: `${formatNumber(posts.failed)} failed`, icon: Send },
          ]}
        />
      </Panel>
      <Section title="How well it works">
        <Frame className="grid grid-cols-2 lg:grid-cols-4">
          <Dial label="First clip within an hour" pct={service.firstClip.withinHourPct} detail={service.firstClip.samples ? `Of ${formatNumber(service.firstClip.samples)} recordings` : 'No first clips yet'} />
          <Dial label="Clips that worked" pct={clips.successPct} tone={rateTone(clips.successPct)} detail={was(clips.successPctBefore, `${formatNumber(clips.failed)} failed`)} />
          <Dial label="Posts that worked" pct={posts.successPct} tone={rateTone(posts.successPct)} detail={was(posts.successPctBefore, `${formatNumber(posts.failed)} failed`)} />
          <Dial label="Clips people kept" pct={kept.pct} detail={`Of ${formatNumber(kept.decided)} they decided on`} />
        </Frame>
        <StatStrip
          stats={toStats([
            payingStartStat(service),
            firstClipStat(service),
            { label: 'Checking speed', value: rec.speed === null ? <EmptyValue>{NOT_APPLICABLE}</EmptyValue> : `${Math.round(rec.speed * 10) / 10}×`, note: 'Against playing it through' },
            { label: 'Longest wait now', value: rec.oldestWaitSec === null ? <EmptyValue>{NOT_APPLICABLE}</EmptyValue> : formatDuration(rec.oldestWaitSec), note: 'Oldest recording waiting', href: '/admin/operations' },
            { label: 'Support requests open', value: formatNumber(support.open), note: support.oldestOpenAt ? `Oldest ${timeAgo(support.oldestOpenAt)}` : 'None waiting', href: '/admin/support' },
          ])}
        />
      </Section>
    </>
  );
}

/** Customers at the start of the period, who joined, who left, and how many there are now. */
export function CustomerBridge({ kpis, period }: { kpis: Kpis; period: string }) {
  const r = kpis.revenue;
  return (
    <Panel as="h3" title="Customers gained and lost" meta={`${period} · overdue payers included`}>
      {r.customersAtStart + r.joined === 0 ? (
        <EmptyState compact icon={Users} title="No paying customers yet" description="A workspace counts once it has a subscription." className="m-4" />
      ) : <Bridge label="Customers gained and lost" start={r.customersAtStart} joined={r.joined} lost={r.lost} now={r.customersNow} />}
    </Panel>
  );
}

const dayAxis = (
  <XAxis dataKey="date" tickFormatter={(v) => dayLabel(String(v))} tick={CHART.axis} tickLine={false} axisLine={{ stroke: CHART.grid }} interval="preserveStartEnd" minTickGap={32} />
);
const countAxis = <YAxis tick={CHART.axis} tickLine={false} axisLine={false} width={40} allowDecimals={false} />;

export function ActiveChart({ kpis, period }: { kpis: Kpis; period: string }) {
  const { series } = kpis.engagement;
  return (
    <Panel title="Active workspaces per day" meta={`${period} · played, downloaded or decided on a clip, pasted a replay or switched on auto-clip`}>
      {series.every((p) => p.active === 0) ? (
        <EmptyState compact icon={Activity} title="No activity in this period" description="A workspace counts on each day someone uses it." className="m-4" />
      ) : (
        <TrendArea data={series} field="active" name="Active workspaces" />
      )}
    </Panel>
  );
}

/** All sign-up weeks together: each week's share weighted by the workspaces that have finished it. */
export function retentionCurve(cohorts: Kpis['engagement']['cohorts']) {
  const weeks = cohorts[0]?.activePct.length ?? 0;
  return Array.from({ length: weeks }, (_, i) => {
    const done = cohorts.filter((c) => c.activePct[i] !== null && c.activePct[i] !== undefined);
    const workspaces = done.reduce((n, c) => n + c.workspaces, 0);
    return { week: `Week ${i + 1}`, workspaces, pct: workspaces ? Math.round(done.reduce((n, c) => n + c.activePct[i]! * c.workspaces, 0) / workspaces * 10) / 10 : null };
    // Under five workspaces, one of them swings the line by 20 points or more: those weeks stay in the grid only.
  }).filter((p) => p.pct !== null && p.workspaces >= 5);
}

function RetentionCurve({ cohorts }: { cohorts: Kpis['engagement']['cohorts'] }) {
  const points = retentionCurve(cohorts);
  if (points.length < 2) return null;
  return (
    <Panel as="h3" title="All sign-up weeks together" meta="Share still active, week by week. A line that levels off means people stay.">
      <div className="px-2 pb-3 pt-4">
        <ResponsiveContainer width="100%" height={200}>
          <ComposedChart data={points} margin={{ top: 4, right: 16, left: 0, bottom: 0 }}>
            <CartesianGrid stroke={CHART.grid} vertical={false} />
            <XAxis dataKey="week" tick={CHART.axis} tickLine={false} axisLine={{ stroke: CHART.grid }} interval="preserveStartEnd" minTickGap={16} />
            <YAxis tick={CHART.axis} tickLine={false} axisLine={false} width={48} domain={[0, 100]} tickFormatter={(v) => `${v}%`} />
            <Tooltip {...CHART.tooltip} cursor={{ stroke: CHART.soft }} formatter={(value, _name, item) => [`${value}% of ${formatNumber((item.payload as { workspaces: number }).workspaces)} workspaces`, 'Still active']} />
            <Line isAnimationActive={false} type="linear" dataKey="pct" stroke={CHART.ink} strokeWidth={2} dot={{ r: 4, fill: CHART.ink, stroke: CHART.card, strokeWidth: 2 }} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </Panel>
  );
}

/** Share of each sign-up week still active, week by week: one ink, stronger for a larger share, the number in every cell. */
export function CohortGrid({ kpis }: { kpis: Kpis }) {
  const { cohorts } = kpis.engagement;
  const weeks = cohorts[0]?.activePct.length ?? 0;
  return (
    <Section title="Do people come back?" description="Workspaces by the week they signed up, and the share active in each week after. A week shows once everyone in the row has finished it.">
      <RetentionCurve cohorts={cohorts} />
      <Frame>
        {cohorts.length === 0 ? (
          <EmptyState compact icon={Repeat} title="No sign-ups in the last nine weeks" description="Each sign-up week gets a row here." className="m-4" />
        ) : (
          <DataTable label="Weekly retention by sign-up week">
            <thead>
              <tr>
                <Th>Signed up</Th>
                <Th align="right">Workspaces</Th>
                {Array.from({ length: weeks }, (_, i) => <Th key={i} align="right">{`Week ${i + 1}`}</Th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {cohorts.map((row) => (
                <tr key={row.week}>
                  <Td className="whitespace-nowrap font-medium">{dayLabel(row.week)}</Td>
                  <Td align="right" className="font-mono text-[13px]">{formatNumber(row.workspaces)}</Td>
                  {row.activePct.map((pct, i) => (
                    <td key={i} className="p-0.5 text-right font-mono text-[13px] tabular-nums">
                      {pct === null ? <span className="sr-only">Not finished yet</span> : (
                        // The tint stops at 28% so the figure keeps its contrast in both themes.
                        <span className="block rounded-[4px] px-3.5 py-2" style={{ background: `hsl(var(--foreground) / ${(pct / 100) * 0.28})` }}>{Math.round(pct)}%</span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Frame>
    </Section>
  );
}

export function RecordingsChart({ kpis, period }: { kpis: Kpis; period: string }) {
  const { series, recordings } = kpis.service;
  return (
    <Panel as="h3" className="lg:col-span-2" title="Recordings found and checked" meta={`${period} · last 24 hours: ${formatNumber(recordings.found24h)} found, ${formatNumber(recordings.checked24h)} checked`}>
      {series.every((p) => p.found === 0 && p.checked === 0) ? (
        <EmptyState compact icon={ScanSearch} title="No recordings in this period" description="New recordings from watched channels and pasted links show here." className="m-4" />
      ) : (
        <>
          <ChartKey items={[{ label: 'Checked', color: CHART.soft }, { label: 'Found', color: CHART.ink }]} />
          <div className="px-2 pb-3 pt-2">
            <ResponsiveContainer width="100%" height={220}>
              <ComposedChart data={series} margin={{ top: 4, right: 28, left: 0, bottom: 0 }}>
                <CartesianGrid stroke={CHART.grid} vertical={false} />
                {dayAxis}{countAxis}
                <Tooltip {...CHART.tooltip} labelFormatter={(label) => dayLabel(String(label))} />
                <Bar isAnimationActive={false} dataKey="checked" name="Checked" fill={CHART.soft} radius={[4, 4, 0, 0]} maxBarSize={18} />
                <Line isAnimationActive={false} type="linear" dataKey="found" name="Found" stroke={CHART.ink} strokeWidth={2} dot={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </Panel>
  );
}

export function FailureReasons({ kpis }: { kpis: Kpis }) {
  const { failures, clips, posts } = kpis.service;
  const total = clips.failed + posts.failed;
  return (
    <Section
      title="Why things fail"
      count={total ? formatNumber(total) : undefined}
      description="Clips and posts that failed in this period, most common reason first."
      action={total ? <Link href="/admin/operations?state=FAILED" className="inline-flex min-h-6 items-center text-xs text-muted-foreground hover:text-foreground">Open failed jobs</Link> : undefined}
    >
      <Frame>
        {failures.length === 0 ? (
          <p className="flex items-center gap-2.5 px-4 py-2.5 text-sm text-muted-foreground"><CheckCircle2 aria-hidden className="h-4 w-4 text-success" />Nothing failed in this period.</p>
        ) : (
          <DataTable label="Failure reasons" compact>
            <thead><tr><Th>Reason</Th><Th>What</Th><Th align="right">Times</Th><Th align="right" className="hidden sm:table-cell">Of all failures</Th></tr></thead>
            <tbody className="divide-y divide-border">
              {failures.map((row) => (
                <tr key={`${row.kind}|${row.reason}`}>
                  <Td className="min-w-0 break-words">{row.reason}</Td>
                  <Td className="text-muted-foreground">{row.kind === 'CLIP' ? 'Clip' : 'Post'}</Td>
                  <Td align="right" className="font-mono text-[13px]">{formatNumber(row.count)}</Td>
                  <Td align="right" className="hidden font-mono text-[13px] sm:table-cell">{Math.round((row.count / total) * 100)}%</Td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Frame>
    </Section>
  );
}
