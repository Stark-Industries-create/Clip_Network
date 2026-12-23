'use client';

import React from 'react';
import { ArrowDown, ArrowRight } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { share } from '@/lib/viz-math';
import { cn } from '@/lib/utils';
import { CHART } from './kit';
import { NOT_APPLICABLE, dayLabel, formatMoney, formatNumber } from './format';

/**
 * The console's figures. Each has one job: a funnel for steps people drop out of, a ring for parts of a whole, a dial
 * for a rate that should be near 100 %, a flow for work passing through, a bridge for a count that gained and lost,
 * an area for a trend. Every figure prints its numbers as text; colour never carries meaning alone.
 */

/** Ordered parts (plans, tiers) as one ink, strongest first. */
const INK_STEPS = [0.92, 0.6, 0.36, 0.2, 0.12];
export const inkStep = (index: number) => `hsl(var(--foreground) / ${INK_STEPS[Math.min(index, INK_STEPS.length - 1)]})`;

/** Steps people drop out of, narrowing to the share that is left. The biggest drop is named, because that is the one to fix. */
export function FunnelFigure({ label, steps }: { label: string; steps: Array<{ step: string; count: number }> }) {
  const base = steps[0]?.count ?? 0;
  const shares = steps.map((s) => share(s.count, base));
  // Some steps can be skipped (people pay without ever hitting a limit), so a later step may hold more than an earlier
  // one. Only a drop that no later step makes up for counts as one.
  const drops = steps.map((s, i) => (i && steps[i - 1]!.count && steps.slice(i).every((later) => later.count <= s.count) ? 1 - s.count / steps[i - 1]!.count : 0));
  const worst = drops.indexOf(Math.max(...drops));
  // Never thinner than a visible stem, so a step nobody reached still reads as part of the funnel.
  const width = (v: number) => Math.max(1.5, v * 100);
  return (
    <ol aria-label={label} className="px-4 py-4">
      {steps.map((row, i) => {
        const top = width(shares[i]!);
        const bottom = Math.min(top, width(shares[i + 1] ?? shares[i]!));
        return (
          <li key={row.step} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_auto] items-stretch gap-3">
            <span className="self-center py-2 text-sm leading-tight">
              {row.step}
              {i > 0 && i === worst && drops[i]! > 0 && <span className="block text-xs text-warning">Biggest drop: {Math.round(drops[i]! * 100)}% left here</span>}
            </span>
            <svg aria-hidden viewBox="0 0 100 40" preserveAspectRatio="none" className="h-12 w-full self-center">
              <polygon
                points={`${50 - top / 2},1 ${50 + top / 2},1 ${50 + bottom / 2},39 ${50 - bottom / 2},39`}
                fill={CHART.ink} fillOpacity={0.75 - (0.5 * i) / Math.max(1, steps.length - 1)}
              />
            </svg>
            <span className="w-16 self-center text-right font-mono text-[13px] tabular-nums">
              {formatNumber(row.count)}
              <span className="block text-xs text-muted-foreground">{base ? `${Math.round(shares[i]! * 100)}%` : NOT_APPLICABLE}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Parts of a whole as a ring, with the whole in the middle and every part named beside it. */
export function Ring({ label, parts, total, unit }: {
  label: string; parts: Array<{ key: string; label: string; value: number; display?: string }>; total: string; unit: string;
}) {
  const sum = parts.reduce((n, p) => n + Math.max(0, p.value), 0);
  const r = 42;
  const around = 2 * Math.PI * r;
  const starts = parts.map((_, i) => parts.slice(0, i).reduce((n, p) => n + Math.max(0, p.value), 0));
  const shown = parts.filter((p) => p.value > 0).length;
  return (
    <figure aria-label={label} className="flex flex-wrap items-center gap-x-8 gap-y-4 px-5 py-5">
      <div className="relative mx-auto h-36 w-36 shrink-0 sm:mx-0">
        <svg aria-hidden viewBox="0 0 100 100" className="h-full w-full -rotate-90">
          <circle cx="50" cy="50" r={r} fill="none" stroke={CHART.grid} strokeOpacity={0.5} strokeWidth="11" />
          {sum > 0 && parts.map((p, i) => {
            const length = (Math.max(0, p.value) / sum) * around;
            // A small gap keeps neighbouring shades apart; a single part closes the ring.
            const visible = shown > 1 ? Math.max(0.8, length - 1.5) : length;
            return p.value > 0 ? (
              <circle key={p.key} cx="50" cy="50" r={r} fill="none" stroke={inkStep(i)} strokeWidth="11"
                strokeDasharray={`${visible} ${around - visible}`} strokeDashoffset={-(starts[i]! / sum) * around}>
                <title>{`${p.label}: ${p.display ?? formatNumber(p.value)}`}</title>
              </circle>
            ) : null;
          })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
          <span className="font-display text-xl font-semibold leading-6 tabular-nums">{total}</span>
          <span className="text-xs text-muted-foreground">{unit}</span>
        </div>
      </div>
      <figcaption className="min-w-[12rem] flex-1">
        <ul className="divide-y divide-border">
          {parts.map((p, i) => (
            <li key={p.key} className="flex items-center gap-2.5 py-2 text-sm">
              <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-[2px]" style={{ background: inkStep(i) }} />
              <span className="min-w-0 flex-1 truncate">{p.label}</span>
              <span className="font-mono text-[13px] tabular-nums">{p.display ?? formatNumber(p.value)}</span>
              <span className="w-10 text-right font-mono text-xs tabular-nums text-muted-foreground">{sum ? `${Math.round((Math.max(0, p.value) / sum) * 100)}%` : NOT_APPLICABLE}</span>
            </li>
          ))}
        </ul>
      </figcaption>
    </figure>
  );
}

/** A rate that should be near 100 %, as a half dial. `null` draws an empty dial and says there is nothing to measure. */
export function Dial({ label, pct, detail, tone = 'default' }: { label: string; pct: number | null; detail: string; tone?: 'default' | 'warning' | 'danger' | 'success' }) {
  const color = tone === 'danger' ? CHART.bad : tone === 'warning' ? CHART.warn : tone === 'success' ? CHART.good : CHART.ink;
  const arc = 'M 10 52 A 40 40 0 0 1 90 52';
  return (
    <figure className="flex min-w-0 flex-col items-center px-3 py-5 text-center">
      <div className="relative w-full max-w-[9.5rem]">
        <svg aria-hidden viewBox="0 0 100 58" className="w-full">
          <path d={arc} fill="none" stroke={CHART.grid} strokeWidth="8" strokeLinecap="round" />
          {pct !== null && pct > 0 && <path d={arc} pathLength={100} fill="none" stroke={color} strokeWidth="8" strokeLinecap="round" strokeDasharray={`${pct} 200`} />}
        </svg>
        <span className={cn('absolute inset-x-0 bottom-0 font-display text-xl font-semibold leading-7 tabular-nums', pct === null && 'text-muted-foreground')}>
          {pct === null ? NOT_APPLICABLE : `${pct}%`}
        </span>
      </div>
      <figcaption className="mt-2">
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-xs text-muted-foreground">{detail}</span>
      </figcaption>
    </figure>
  );
}

/** Shares side by side as dots on one 0-100 % line, largest first: positions compare better than bar lengths here. */
export function DotPlot({ label, rows }: { label: string; rows: Array<{ key: string; label: string; pct: number; detail: string }> }) {
  return (
    <ul aria-label={label} className="px-5 py-3">
      {[...rows].sort((a, b) => b.pct - a.pct).map((row) => (
        <li key={row.key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto] items-center gap-3 py-2 text-sm">
          <span className="leading-tight">{row.label}</span>
          <span aria-hidden className="relative mx-1.5 block h-3" title={`${row.label}: ${row.pct}% (${row.detail})`}>
            <span className="absolute inset-x-0 top-1/2 border-t border-border" />
            <span className="absolute left-0 top-1/2 border-t-2 border-muted-foreground" style={{ width: `${Math.min(100, row.pct)}%`, marginTop: -0.5 }} />
            <span className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground" style={{ left: `${Math.min(100, row.pct)}%` }} />
          </span>
          <span className="w-20 text-right font-mono text-[13px] tabular-nums">{Math.round(row.pct)}% <span className="text-xs text-muted-foreground">· {row.detail}</span></span>
        </li>
      ))}
    </ul>
  );
}

export interface FlowStep { key: string; label: string; value: string; detail: string; icon: LucideIcon; tone?: 'default' | 'warning' | 'danger' }

/** Work passing through, in order: across on wide screens, down on phones. */
export function Flow({ label, steps }: { label: string; steps: FlowStep[] }) {
  return (
    <ol aria-label={label} className="flex flex-col px-4 py-5 lg:flex-row lg:items-start">
      {steps.map((step, i) => (
        <li key={step.key} className="flex min-w-0 flex-1 flex-col lg:flex-row lg:items-start">
          {i > 0 && (
            <span aria-hidden className="flex w-10 shrink-0 justify-center py-1.5 text-muted-foreground lg:h-10 lg:items-center lg:py-0">
              <ArrowDown className="h-4 w-4 lg:hidden" /><ArrowRight className="hidden h-4 w-4 lg:block" />
            </span>
          )}
          <span className="flex min-w-0 items-center gap-3 lg:flex-col lg:items-start">
            <span aria-hidden className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-border bg-secondary',
              step.tone === 'warning' && 'border-warning/50 text-warning', step.tone === 'danger' && 'border-destructive/50 text-destructive')}>
              <step.icon className="h-4 w-4" />
            </span>
            <span className="min-w-0">
              <span className="block text-xs text-muted-foreground">{step.label}</span>
              <span className="block font-display text-xl font-semibold leading-7 tabular-nums">{step.value}</span>
              <span className="block text-xs text-muted-foreground">{step.detail}</span>
            </span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** How a count got from its start to now: what joined, what left. start - lost + joined = now. */
export function Bridge({ label, start, joined, lost, now }: { label: string; start: number; joined: number; lost: number; now: number }) {
  const max = Math.max(1, start + joined);
  const bars = [
    { key: 'start', label: 'At the start', value: formatNumber(start), from: 0, to: start, color: CHART.soft },
    { key: 'joined', label: 'Joined', value: `+${formatNumber(joined)}`, from: start, to: start + joined, color: CHART.good },
    { key: 'lost', label: 'Left', value: `−${formatNumber(lost)}`, from: now, to: start + joined, color: CHART.bad },
    { key: 'now', label: 'Now', value: formatNumber(now), from: 0, to: now, color: CHART.ink },
  ];
  return (
    <ol aria-label={label} className="grid grid-cols-4 px-4 pb-4 pt-5">
      {bars.map((bar, i) => (
        <li key={bar.key} className="min-w-0 text-center">
          <span aria-hidden className="relative block h-36 border-b border-border">
            {/* The level carried over from the bar before. */}
            {i > 0 && <span className="absolute left-0 right-1/2 border-t border-dashed border-muted-foreground/50" style={{ bottom: `${((i === 1 ? start : i === 2 ? start + joined : now) / max) * 100}%` }} />}
            <span
              className="absolute left-1/2 w-3/5 max-w-14 -translate-x-1/2 rounded-[3px]"
              style={{ bottom: `${(bar.from / max) * 100}%`, height: `max(2px, ${((bar.to - bar.from) / max) * 100}%)`, background: bar.color }}
            />
          </span>
          <span className="mt-2 block font-display text-lg font-semibold tabular-nums leading-6">{bar.value}</span>
          <span className="block text-xs text-muted-foreground">{bar.label}</span>
        </li>
      ))}
    </ol>
  );
}

/** A trend as a filled line. With `running`, each day adds to the days before it, so the end is the period's total. */
export function TrendArea<T extends { date: string }>({ data, field, name, money = false, running = false, color = CHART.ink, height = 220 }: {
  data: T[]; field: keyof T & string; name: string; money?: boolean; running?: boolean; color?: string; height?: number;
}) {
  const fill = React.useId().replace(/:/g, '');
  const text = (value: unknown) => (money ? formatMoney(Number(value)) : formatNumber(Number(value)));
  let sum = 0;
  const points = data.map((row) => {
    const day = Number(row[field]) || 0;
    sum += day;
    return { date: row.date, value: running ? sum : day, day };
  });
  return (
    <div className="px-2 pb-3 pt-4">
      <ResponsiveContainer width="100%" height={height}>
        <AreaChart data={points} margin={{ top: 4, right: 28, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id={fill} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.22} />
              <stop offset="100%" stopColor={color} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={CHART.grid} vertical={false} />
          <XAxis dataKey="date" tickFormatter={(v) => dayLabel(String(v))} tick={CHART.axis} tickLine={false} axisLine={{ stroke: CHART.grid }} interval="preserveStartEnd" minTickGap={32} />
          <YAxis tick={CHART.axis} tickLine={false} axisLine={false} width={money ? 60 : 40} allowDecimals={false} tickFormatter={text} />
          <Tooltip
            {...CHART.tooltip}
            cursor={{ stroke: CHART.soft }}
            labelFormatter={(label) => dayLabel(String(label))}
            formatter={(value, _name, item) => [running ? `${text(value)} (${text((item.payload as { day: number }).day)} that day)` : text(value), name]}
          />
          <Area isAnimationActive={false} type={running ? 'stepAfter' : 'linear'} dataKey="value" name={name} stroke={color} strokeWidth={2} fill={`url(#${fill})`} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
