'use client';

import React, { useMemo } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { CHART_AXIS_TICK, CHART_BAR_CURSOR, CHART_GRID, compactNumber } from '@/lib/chart-colors';
import { chartBars, METRICS, type DayPoint, type Metric } from '@/lib/analytics-range';
import { cn } from '@/lib/utils';

const NAMES: Record<Metric, string> = { views: 'Views', likes: 'Likes', comments: 'Comments', shares: 'Shares' };
const dayText = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

/**
 * The top of Analytics: each number is a tab, and the chart under them draws the chosen one. Bars stand on the day the
 * clips were posted, because platforms give a clip's running total and not its views per day.
 */
export function MetricChart({ totals, days, from, to, metric, onMetric, empty }: {
  totals: Record<Metric, number | null>; days: readonly DayPoint[]; from: string; to: string;
  metric: Metric; onMetric: (metric: Metric) => void; empty?: React.ReactNode;
}) {
  const { bars, byWeek } = useMemo(() => chartBars(days, metric, from, to), [days, metric, from, to]);
  const name = NAMES[metric];
  const tabs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const move = (event: React.KeyboardEvent, at: number) => {
    const keys: Record<string, number> = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: METRICS.length - 1 };
    const next = keys[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const index = (next + METRICS.length) % METRICS.length;
    onMetric(METRICS[index]!);
    tabs.current[index]?.focus();
  };
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div role="tablist" aria-label="Number to chart" className="grid grid-cols-2 border-b border-border sm:grid-cols-4">
        {METRICS.map((key, i) => {
          const on = key === metric;
          const total = totals[key];
          return (
            <button key={key} ref={(element) => { tabs.current[i] = element; }} type="button" role="tab" id={`metric-${key}`} aria-selected={on}
              aria-controls="metric-chart" tabIndex={on ? 0 : -1} onClick={() => onMetric(key)} onKeyDown={(event) => move(event, i)}
              className={cn('relative min-w-0 px-5 py-4 text-left transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none',
                on ? 'bg-secondary/60' : 'hover:bg-secondary/30')}>
              <span className={cn('block text-sm', on ? 'text-foreground' : 'text-muted-foreground')}>{NAMES[key]}</span>
              <span className="mt-1 block truncate font-display text-2xl font-semibold tabular-nums sm:text-[28px]"
                title={total === null ? 'Not reported by the platforms' : total.toLocaleString()}>
                {total === null ? '–' : compactNumber(total)}
              </span>
              {on && <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-foreground" />}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id="metric-chart" aria-labelledby={`metric-${metric}`} className="p-5">
        {empty ?? (
          <>
            <p className="text-sm text-muted-foreground">{name} by the {byWeek ? 'week' : 'day'} the clips were posted</p>
            <div className="mt-4 h-72" aria-hidden>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={bars} margin={{ top: 4, right: 0, left: 0, bottom: 0 }} barCategoryGap="20%">
                  <CartesianGrid stroke={CHART_GRID} vertical={false} />
                  <XAxis dataKey="day" tick={CHART_AXIS_TICK} tickLine={false} axisLine={{ stroke: CHART_GRID }} minTickGap={36} tickFormatter={dayText} />
                  <YAxis orientation="right" tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} width={44} tickFormatter={compactNumber} allowDecimals={false} />
                  <Tooltip cursor={CHART_BAR_CURSOR} content={({ active, payload }) => {
                    const bar = payload?.[0]?.payload as (typeof bars)[number] | undefined;
                    return active && bar ? (
                      <div className="rounded-md border border-border bg-card px-3 py-2 text-xs shadow-lg">
                        <p className="text-muted-foreground">{byWeek ? 'Week of ' : ''}{dayText(bar.day)}</p>
                        <p className="mt-0.5 text-sm font-medium tabular-nums">{bar.value.toLocaleString()} {name.toLowerCase()}</p>
                        <p className="text-muted-foreground">{bar.posts} {bar.posts === 1 ? 'post' : 'posts'}</p>
                      </div>
                    ) : null;
                  }} />
                  <Bar dataKey="value" fill="hsl(var(--foreground) / 0.85)" radius={[2, 2, 0, 0]} maxBarSize={28} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <ul className="sr-only">
              {bars.filter((bar) => bar.posts > 0).map((bar) => <li key={bar.day}>{dayText(bar.day)}: {bar.value} {name.toLowerCase()}, {bar.posts} posted</li>)}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
