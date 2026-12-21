'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { Globe2, MapPinOff, X } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Globe, GlobeKey, GLOBE_METRICS, metricValue, type GlobeMetric } from '@/components/admin/console/Globe';
import { EventFeed, LocationNote, toPulses, type GlobeData } from '@/components/admin/console/live';
import {
  AdminPage, BarList, CHART, ChartKey, DataBoundary, DataTable, EmptyState, FactList, Frame, LoadingPanel, LoadingSheet, Panel,
  RefreshControl, Section, Segmented, StatStrip, Td, Th, queryString, useAdminData,
} from '@/components/admin/console/kit';
import { countryName, dayLabel, formatMoney, formatNumber } from '@/components/admin/console/format';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const WINDOWS = [
  { value: 24, label: '24 h' },
  { value: 168, label: '7 days' },
  { value: 720, label: '30 days' },
];

type Point = NonNullable<GlobeData['timeline']>['points'][number];

/** "14:00" for hours, "21 Dec" for days, both in UTC like the console's clock. */
function bucketLabel(start: string, stepHours: number) {
  return stepHours < 24 ? `${start.slice(11, 13)}:00` : dayLabel(start.slice(0, 10));
}

function share(part: number, whole: number) {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : '–';
}

const tooltipProps = {
  contentStyle: CHART.tooltip.contentStyle,
  labelStyle: CHART.tooltip.labelStyle,
  itemStyle: CHART.tooltip.itemStyle,
  cursor: CHART.tooltip.cursor,
};

export default function AdminLivePage() {
  const [hours, setHours] = useState(168);
  const [metric, setMetric] = useState<GlobeMetric>('activity');
  const [focus, setFocus] = useState<string | null>(null);
  const state = useAdminData<GlobeData>(`/api/v1/admin/console/globe${queryString({ hours })}`, { refreshMs: 30_000 });
  const pulses = useMemo(() => (state.data ? toPulses(state.data.recent) : []), [state.data]);

  return (
    <AdminPage
      title="Live map"
      description="Payments, new accounts and sign-ins by country. Updates every 30 seconds; new events ring in lime."
      actions={(
        <>
          <Segmented label="Period" value={hours} options={WINDOWS} onChange={(value) => { setHours(value); setFocus(null); }} />
          <RefreshControl updatedAt={state.updatedAt} refreshing={state.refreshing} onRefresh={state.reload} />
        </>
      )}
    >
      <DataBoundary
        state={state}
        loading={(
          <>
            <Section title="In this period"><LoadingSheet count={5} /></Section>
            <Section title="Map and latest events">
              <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]"><LoadingPanel label="Loading the map" rows={10} /><LoadingPanel rows={8} /></div>
            </Section>
          </>
        )}
      >
        {(data) => {
          const period = WINDOWS.find((w) => w.value === data.hours)?.label ?? '';
          // Located totals, for each country's share. The period's totals below count every event, located or not.
          const located = data.countries.reduce((sum, c) => ({
            payments: sum.payments + c.payments, revenue: sum.revenue + Math.max(0, c.revenueCents), signups: sum.signups + c.signups, signIns: sum.signIns + c.signIns,
          }), { payments: 0, revenue: 0, signups: 0, signIns: 0 });
          const points: Point[] = data.timeline?.points ?? [];
          const stepHours = data.timeline?.stepHours ?? 24;
          const all = points.reduce((sum, p) => ({
            signups: sum.signups + p.signups, signIns: sum.signIns + p.signIns, payments: sum.payments + p.payments,
            failed: sum.failed + p.failed, refunds: sum.refunds + p.refunds, revenue: sum.revenue + p.revenueCents,
          }), { signups: 0, signIns: 0, payments: 0, failed: 0, refunds: 0, revenue: 0 });
          const chartData = points.map((p) => ({ ...p, label: bucketLabel(p.start, stepHours) }));
          const metricLabel = GLOBE_METRICS.find((m) => m.value === metric)?.label ?? '';
          const ranked = data.countries
            .map((c) => ({ c, value: metricValue(c, metric) }))
            .filter((row) => row.value > 0)
            .sort((a, b) => b.value - a.value)
            .slice(0, 8);
          const chosen = focus ? data.countries.find((c) => c.code === focus) ?? null : null;
          const per = stepHours < 24 ? 'per hour, UTC' : 'per day, UTC';

          return (
            <>
              {data.timeline && (
                <Section title="In this period" description={`Every event in the last ${period}, with or without a country.`}>
                  <StatStrip
                    stats={[
                      { label: 'New accounts', value: formatNumber(all.signups) },
                      { label: 'Sign-ins', value: formatNumber(all.signIns), sub: 'Not counting the first, at sign-up' },
                      {
                        label: 'Payments', value: formatNumber(all.payments),
                        sub: all.failed || all.refunds ? `${formatNumber(all.failed)} failed · ${formatNumber(all.refunds)} refunded` : 'None failed or refunded',
                      },
                      { label: 'US dollars', value: formatMoney(all.revenue), sub: 'After refunds; other currencies not counted' },
                      {
                        label: 'With a country', value: share(data.coverage.located, data.coverage.events),
                        sub: `${formatNumber(data.coverage.located)} of ${formatNumber(data.coverage.events)} events · ${formatNumber(data.countries.length)} ${data.countries.length === 1 ? 'country' : 'countries'}`,
                      },
                    ]}
                  />
                </Section>
              )}

              <Section title="Map and latest events">
              <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
                <Panel
                  as="h3"
                  title="Activity by country"
                  meta={`${data.countries.length} ${data.countries.length === 1 ? 'country' : 'countries'} · ${period}`}
                  bodyClassName="space-y-3 p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs text-muted-foreground">Marker size</span>
                    <Segmented label="Marker size" value={metric} options={GLOBE_METRICS} onChange={setMetric} />
                  </div>
                  <Globe countries={data.countries} pulses={pulses} focus={focus} onSelect={setFocus} metric={metric} />
                  <GlobeKey />
                  {chosen && (
                    <div className="rounded-md border border-border p-3" aria-live="polite">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <p className="text-sm font-medium">{countryName(chosen.code)}</p>
                        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setFocus(null)}>
                          <X aria-hidden className="h-3.5 w-3.5" />Clear
                        </Button>
                      </div>
                      <FactList
                        items={[
                          { label: 'New accounts', value: `${formatNumber(chosen.signups)} · ${share(chosen.signups, located.signups)} of located` },
                          { label: 'Sign-ins', value: `${formatNumber(chosen.signIns)} · ${share(chosen.signIns, located.signIns)} of located` },
                          { label: 'Payments', value: `${formatNumber(chosen.payments)} · ${share(chosen.payments, located.payments)} of located` },
                          { label: 'US dollars', value: `${formatMoney(chosen.revenueCents)} · ${share(Math.max(0, chosen.revenueCents), located.revenue)} of located` },
                        ]}
                      />
                    </div>
                  )}
                  {data.countries.length === 0 && (
                    <p className="flex items-start justify-center gap-2 text-center text-sm text-muted-foreground">
                      <MapPinOff aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
                      No activity with a country in this period.
                    </p>
                  )}
                  {data.countries.length > 0 && ranked.length === 0 && (
                    <p className="text-center text-sm text-muted-foreground">No country has any {metricLabel.toLowerCase()} in this period.</p>
                  )}
                  <LocationNote data={data} />
                  {!data.paymentsConfigured && (
                    <p className="text-xs text-muted-foreground">
                      Dodo Payments is not connected, so no real payments arrive yet.{' '}
                      <Link href="/admin/integrations" className="underline underline-offset-2 hover:text-foreground">Connect it</Link>.
                    </p>
                  )}
                </Panel>

                <Panel as="h3" title="Happening now" count={`${formatNumber(data.recent.length)} latest`} bodyClassName="max-h-[640px] overflow-y-auto">
                  {data.recent.length ? <EventFeed recent={data.recent} /> : (
                    <EmptyState compact icon={Globe2} title="Quiet so far" description="Payments, new accounts and sign-ins in this period appear here as they happen." className="m-4" />
                  )}
                </Panel>
              </div>
              </Section>

              {data.timeline && (
                <Section title="Over time" description={`Every event, ${per}.`}>
                  <div className="grid gap-6 lg:grid-cols-2">
                    <Panel as="h3" title="New accounts and sign-ins" meta={`${formatNumber(all.signups + all.signIns)} in all`} bodyClassName="pb-4">
                      <ChartKey items={[{ label: 'New accounts', color: CHART.ink }, { label: 'Sign-ins', color: CHART.soft }]} />
                      <div className="h-56 px-2 pt-3" role="img" aria-label={`New accounts and sign-ins ${per}: ${formatNumber(all.signups)} new accounts and ${formatNumber(all.signIns)} sign-ins in all.`}>
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={chartData} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
                            <CartesianGrid stroke={CHART.grid} strokeDasharray="3 3" vertical={false} />
                            <XAxis dataKey="label" tick={CHART.axis} tickLine={false} axisLine={{ stroke: CHART.grid }} interval="preserveStartEnd" minTickGap={24} />
                            <YAxis tick={CHART.axis} tickLine={false} axisLine={false} width={36} allowDecimals={false} />
                            <Tooltip {...tooltipProps} />
                            <Bar dataKey="signups" name="New accounts" stackId="people" fill={CHART.ink} isAnimationActive={false} />
                            <Bar dataKey="signIns" name="Sign-ins" stackId="people" fill={CHART.soft} radius={[2, 2, 0, 0]} isAnimationActive={false} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </Panel>
                    <Panel as="h3" title="Payments" meta={`${formatNumber(all.payments)} paid · ${formatMoney(all.revenue)}`} bodyClassName="pb-4">
                      <ChartKey items={[{ label: 'Paid', color: CHART.good }, { label: 'Failed', color: CHART.bad }, { label: 'Refunded', color: CHART.warn }]} />
                      <div className="h-56 px-2 pt-3" role="img" aria-label={`Payments ${per}: ${formatNumber(all.payments)} paid, ${formatNumber(all.failed)} failed and ${formatNumber(all.refunds)} refunded.`}>
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={chartData} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
                            <CartesianGrid stroke={CHART.grid} strokeDasharray="3 3" vertical={false} />
                            <XAxis dataKey="label" tick={CHART.axis} tickLine={false} axisLine={{ stroke: CHART.grid }} interval="preserveStartEnd" minTickGap={24} />
                            <YAxis tick={CHART.axis} tickLine={false} axisLine={false} width={36} allowDecimals={false} />
                            <Tooltip {...tooltipProps} />
                            <Bar dataKey="payments" name="Paid" stackId="pay" fill={CHART.good} isAnimationActive={false} />
                            <Bar dataKey="failed" name="Failed" stackId="pay" fill={CHART.bad} isAnimationActive={false} />
                            <Bar dataKey="refunds" name="Refunded" stackId="pay" fill={CHART.warn} radius={[2, 2, 0, 0]} isAnimationActive={false} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </Panel>
                  </div>
                </Section>
              )}

              <Section
                title="By country"
                count={data.countries.length ? formatNumber(data.countries.length) : undefined}
                description="Only events with a country. Choose a country to turn the globe to it."
              >
              <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
                <Frame>
                  {data.countries.length ? (
                    <DataTable label="Activity by country">
                      <thead>
                        <tr><Th>Country</Th><Th align="right">Payments</Th><Th align="right">US dollars</Th><Th align="right">New accounts</Th><Th align="right">Sign-ins</Th></tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {data.countries.map((c) => (
                          <tr key={c.code} className={cn(focus === c.code && 'bg-secondary/60')}>
                            <Td>
                              <button
                                type="button"
                                onClick={() => setFocus(focus === c.code ? null : c.code)}
                                aria-pressed={focus === c.code}
                                className="text-left font-medium outline-none hover:underline focus-visible:rounded focus-visible:ring-2 focus-visible:ring-ring"
                              >
                                {countryName(c.code)}
                              </button>
                            </Td>
                            <Td align="right" className="font-mono">{formatNumber(c.payments)}</Td>
                            <Td align="right" className="font-mono">{formatMoney(c.revenueCents)}</Td>
                            <Td align="right" className="font-mono">{formatNumber(c.signups)}</Td>
                            <Td align="right" className="font-mono">{formatNumber(c.signIns)}</Td>
                          </tr>
                        ))}
                      </tbody>
                    </DataTable>
                  ) : (
                    <EmptyState
                      compact
                      icon={MapPinOff}
                      title="No countries yet"
                      description="Countries appear once sign-ins or payments with a location arrive. Try a longer period."
                      action={data.hours < 720 ? { label: 'Show 30 days', onClick: () => setHours(720) } : undefined}
                      className="m-4"
                    />
                  )}
                </Frame>
                <Panel as="h3" title="Top countries" meta={metricLabel}>
                  {ranked.length ? (
                    <BarList
                      label={`Top countries by ${metricLabel.toLowerCase()}`}
                      color={metric === 'payments' || metric === 'revenue' ? CHART.good : CHART.soft}
                      rows={ranked.map(({ c, value }) => ({
                        key: c.code, label: countryName(c.code), value,
                        display: metric === 'revenue' ? formatMoney(value) : formatNumber(value),
                      }))}
                    />
                  ) : (
                    <p className="p-4 text-sm text-muted-foreground">No country has any {metricLabel.toLowerCase()} in this period.</p>
                  )}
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
