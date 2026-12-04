'use client';

import React from 'react';
import Link from 'next/link';
import { Gauge, Radar, Scissors } from 'lucide-react';
import { cn } from '@/lib/utils';

/** The parts of `GET /api/v1/workspace/automation` this bar reads. */
export interface LibraryUsage {
  analysisHoursUsed: number;
  monthlyAnalysisHours: number | null;
}

/** A creator as `GET /api/v1/creators` returns it; only the fields that say whether its channel is watched. */
export interface LibraryCreator {
  id: string;
  displayName: string;
  platform?: string;
  autoMonitorEnabled?: boolean;
  watchNewRecordings?: boolean;
}

interface LibraryStatusBarProps {
  /** Recorded hours analysed this month and the plan's allowance, or null until (or unless) it loads. */
  usage: LibraryUsage | null;
  /** Clips made this period and the plan's limit, from the signed-in workspace, or null when unknown. */
  clips: { used: number; limit: number } | null;
  /** Every creator in the workspace, or null until the list loads. */
  creators: LibraryCreator[] | null;
}

/** A thin meter: share used, warning colour from 80%. */
function Meter({ used, total, label }: { used: number; total: number; label: string }) {
  const share = total > 0 ? Math.min(1, used / total) : 0;
  return (
    <span
      role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={Math.min(used, total)}
      className="block h-1 w-full overflow-hidden rounded-full bg-secondary"
    >
      <span className={cn('block h-full rounded-full', share >= 0.8 ? 'bg-warning' : 'bg-primary')} style={{ width: `${share * 100}%` }} />
    </span>
  );
}

/** One figure in the bar: icon, value and a short caption. */
function Stat({ icon, children, caption }: { icon: React.ReactNode; children: React.ReactNode; caption: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-start gap-2.5 px-3 py-2">
      <span aria-hidden="true" className="mt-0.5 shrink-0 text-muted-foreground">{icon}</span>
      <div className="min-w-0 flex-1 space-y-1">
        <p className="truncate text-sm font-semibold tabular-nums">{children}</p>
        <div className="text-[11px] text-muted-foreground">{caption}</div>
      </div>
    </div>
  );
}

/**
 * Top-right of the library: this month's allowance (analysed hours and clips) and which creators' channels
 * are watched for new recordings. Every figure comes from the API; one that has not loaded is left out
 * rather than guessed. Nothing on the API reports file storage, so storage is not shown.
 */
export function LibraryStatusBar({ usage, clips, creators }: LibraryStatusBarProps) {
  const watched = creators?.filter((c) => c.autoMonitorEnabled !== false && c.watchNewRecordings !== false) ?? null;
  const hasHours = usage != null && usage.monthlyAnalysisHours != null;
  if (!hasHours && !clips && !creators) return null;

  return (
    <section
      aria-label="Plan usage and auto-import"
      className="grid w-full min-w-0 grid-cols-1 divide-y divide-border rounded-xl border border-border bg-card sm:w-auto sm:grid-flow-col sm:auto-cols-fr sm:divide-x sm:divide-y-0"
    >
      {hasHours && (
        <Stat
          icon={<Gauge className="h-4 w-4" />}
          caption={<div className="w-full min-w-[7rem] space-y-1"><Meter used={usage.analysisHoursUsed} total={usage.monthlyAnalysisHours!} label="Analysis hours used this month" /><span>analysis hours this month</span></div>}
        >
          {usage.analysisHoursUsed} <span className="font-normal text-muted-foreground">/ {usage.monthlyAnalysisHours} h</span>
        </Stat>
      )}
      {clips && (
        <Stat
          icon={<Scissors className="h-4 w-4" />}
          caption={<div className="w-full min-w-[7rem] space-y-1"><Meter used={clips.used} total={clips.limit} label="Clips made this month" /><span>clips this month</span></div>}
        >
          {clips.used} <span className="font-normal text-muted-foreground">/ {clips.limit}</span>
        </Stat>
      )}
      {watched && creators && (
        <Stat
          icon={<Radar className={cn('h-4 w-4', watched.length > 0 && 'text-primary')} />}
          caption={<Link href="/creators" className="underline-offset-2 hover:text-primary hover:underline">Manage channels</Link>}
        >
          {creators.length === 0 ? (
            <span className="font-normal text-muted-foreground">Auto-import off</span>
          ) : (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className={cn('h-1.5 w-1.5 rounded-full', watched.length > 0 ? 'bg-success' : 'bg-muted-foreground')} />
              {watched.length} of {creators.length} <span className="font-normal text-muted-foreground">{creators.length === 1 ? 'channel' : 'channels'} watched</span>
            </span>
          )}
        </Stat>
      )}
    </section>
  );
}
