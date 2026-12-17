import React from 'react';
import { cn } from '@/lib/utils';

/** The parts of `GET /api/v1/workspace/automation` this line reads. */
export interface LibraryUsage {
  analysisHoursUsed: number;
  monthlyAnalysisHours: number | null;
}

/** A creator as `GET /api/v1/creators` returns it; only the fields the Recordings page reads. */
export interface LibraryCreator {
  id: string;
  displayName: string;
  platform?: string;
  autoMonitorEnabled?: boolean;
}

/** "12 of 40 hours", in the warning colour from 80%. */
function Used({ used, total, unit }: { used: number; total: number; unit: string }) {
  return (
    <span className={cn(total > 0 && used / total >= 0.8 && 'text-warning')}>
      <span className="font-mono tabular-nums">{used}</span> of <span className="font-mono tabular-nums">{total}</span> {unit}
    </span>
  );
}

/**
 * What this month used of the plan, as one quiet line under the recordings. A figure that has not loaded is left
 * out rather than guessed.
 */
export function LibraryStatusBar({ usage, clips }: {
  usage: LibraryUsage | null;
  /** Clips made this period and the plan's limit, or null when unknown. */
  clips: { used: number; limit: number } | null;
}) {
  const hours = usage && usage.monthlyAnalysisHours !== null ? { used: usage.analysisHoursUsed, total: usage.monthlyAnalysisHours } : null;
  if (!hours && !clips) return null;
  return (
    <p className="text-xs text-muted-foreground">
      Used this month: {hours && <Used used={hours.used} total={hours.total} unit="hours of video" />}
      {hours && clips && ', '}
      {clips && <Used used={clips.used} total={clips.limit} unit="clips" />}
    </p>
  );
}
