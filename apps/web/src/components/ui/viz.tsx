'use client';

import React from 'react';
import Link from 'next/link';
import { funnelShares, percent, share, sparkPath, splitWidths } from '@/lib/viz-math';
import { cn } from '@/lib/utils';

/**
 * Small infographics shared by the app pages. They draw with the theme's neutral and status colours (lime stays for
 * the main action), every one carries its numbers as text for screen readers, and none animates when motion is
 * reduced.
 */

export type Tone = 'strong' | 'soft' | 'faint' | 'success' | 'warning' | 'danger';

const FILL: Record<Tone, string> = {
  strong: 'bg-foreground', soft: 'bg-foreground/55', faint: 'bg-foreground/25',
  success: 'bg-success', warning: 'bg-warning', danger: 'bg-destructive',
};
const STROKE: Record<Tone, string> = {
  strong: 'text-foreground', soft: 'text-foreground/60', faint: 'text-foreground/30',
  success: 'text-success', warning: 'text-warning', danger: 'text-destructive',
};

/** One number against its limit, as a labelled bar ("12 of 40 clips used"). */
export function Meter({ label, value, max, detail, tone = 'strong', className }: {
  label: string; value: number; max: number; detail?: React.ReactNode; tone?: Tone; className?: string;
}) {
  return (
    <div className={cn('space-y-1.5', className)}>
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-mono tabular-nums text-foreground">{detail ?? `${value} / ${max}`}</span>
      </div>
      <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={Math.max(max, 0)} aria-valuenow={Math.max(0, Math.min(value, max))}
        className="h-1.5 overflow-hidden rounded-full bg-secondary">
        <div className={cn('h-full rounded-full transition-[width] duration-500 ease-out motion-reduce:transition-none', FILL[tone])}
          style={{ width: `${share(value, max) * 100}%` }} />
      </div>
    </div>
  );
}

export type SplitPart = { key: string; label: string; value: number; tone: Tone };

/** How a whole splits into parts, as one bar with a legend underneath (the legend carries the numbers). */
export function SplitBar({ parts, label, className, legend = true }: {
  parts: SplitPart[]; label: string; className?: string; legend?: boolean;
}) {
  const widths = splitWidths(parts.map((p) => p.value));
  const total = parts.reduce((sum, p) => sum + Math.max(0, p.value), 0);
  return (
    <figure className={cn('space-y-2', className)} aria-label={label}>
      <div className="flex h-2.5 gap-px overflow-hidden rounded-full bg-secondary" aria-hidden>
        {parts.map((part, i) => widths[i] ? (
          <div key={part.key} className={cn('h-full', FILL[part.tone])} style={{ width: `${widths[i]}%` }} title={`${part.label}: ${part.value}`} />
        ) : null)}
      </div>
      {legend && (
        <figcaption>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {parts.map((part) => (
              <li key={part.key} className="flex items-center gap-1.5">
                <span aria-hidden className={cn('h-2 w-2 rounded-full', FILL[part.tone])} />
                <span className="text-muted-foreground">{part.label}</span>
                <span className="font-mono tabular-nums">{part.value}</span>
                {total > 0 && <span className="sr-only">({percent(part.value, total)}%)</span>}
              </li>
            ))}
          </ul>
        </figcaption>
      )}
    </figure>
  );
}

/** A small trend line with a soft area under it. Screen readers hear the label with the total and the day count. */
export function Sparkline({ points, label, tone = 'strong', width = 120, height = 32, className }: {
  points: number[]; label: string; tone?: Tone; width?: number; height?: number; className?: string;
}) {
  const line = sparkPath(points, width, height);
  if (!line) return null;
  const area = `${line} L${(width - 2).toFixed(1)} ${height} L2 ${height} Z`;
  const total = points.reduce((a, b) => a + b, 0);
  return (
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img"
      aria-label={`${label}: ${total} in the last ${points.length} days`} className={cn('h-8 w-full overflow-visible', STROKE[tone], className)}>
      {points.length > 1 && <path d={area} fill="currentColor" opacity={0.12} />}
      <path d={line} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** A big number with a caption and an optional picture under it (a sparkline, a meter or a split bar). */
export function StatTile({ label, value, hint, href, children, className }: {
  label: string; value: React.ReactNode; hint?: React.ReactNode; href?: string; children?: React.ReactNode; className?: string;
}) {
  const body = (
    <>
      <span className="block text-xs text-muted-foreground">{label}</span>
      <span className="block font-display text-2xl font-semibold tabular-nums leading-none">{value}</span>
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      {children && <span className="mt-auto block pt-1">{children}</span>}
    </>
  );
  const box = 'flex min-w-0 flex-col gap-2 rounded-md border border-border bg-card p-4';
  return href ? (
    <Link href={href} className={cn(box, 'transition-colors hover:border-foreground/30 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring', className)}>{body}</Link>
  ) : <div className={cn(box, className)}>{body}</div>;
}

export type FunnelStep = { key: string; label: string; value: number; href?: string };

/**
 * Steps a clip goes through, left to right, each bar measured against the first so the drop between steps shows.
 * Each step can link to the page where those items live.
 */
export function Funnel({ steps, label, className }: { steps: FunnelStep[]; label: string; className?: string }) {
  const shares = funnelShares(steps.map((s) => s.value));
  const first = steps[0];
  return (
    <ol aria-label={label} className={cn('grid gap-3', className)} style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
      {steps.map((step, i) => {
        const body = (
          <>
            <span className="block truncate text-xs text-muted-foreground">{step.label}</span>
            <span className="mt-1 block font-display text-xl font-semibold tabular-nums leading-none">{step.value}</span>
            <span aria-hidden className="mt-2 flex h-12 items-end">
              <span className={cn('w-full rounded-sm', i === steps.length - 1 ? 'bg-success' : i === 0 ? 'bg-foreground/80' : 'bg-foreground/45')}
                style={{ height: `${Math.max(step.value > 0 ? 8 : 3, (shares[i] ?? 0) * 100)}%` }} />
            </span>
            {i > 0 && first && first.value > 0 && (
              <span className="mt-1 block truncate font-mono text-[11px] tabular-nums text-muted-foreground">{percent(step.value, first.value)}%</span>
            )}
          </>
        );
        return (
          <li key={step.key} className="min-w-0">
            {step.href ? (
              <Link href={step.href} className="-m-1 block rounded-md p-1 hover:bg-secondary/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">{body}</Link>
            ) : body}
          </li>
        );
      })}
    </ol>
  );
}
