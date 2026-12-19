'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/dialog';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest, type ClipJob } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { cn } from '@/lib/utils';

/** "Part 2 of 3" for a clip in a series, else null. */
export function seriesLabel(clip: Pick<ClipJob, 'seriesPart' | 'series'>) {
  if (!clip.seriesPart || !clip.series) return null;
  return `Part ${clip.seriesPart} of ${clip.series.partCount}`;
}

/** The part number as a small timecode-style label, for cards and rows. */
export function SeriesTag({ clip, className }: { clip: Pick<ClipJob, 'seriesPart' | 'series'>; className?: string }) {
  const label = seriesLabel(clip);
  if (!label) return null;
  return (
    <span title={clip.series!.title} className={cn('inline-flex shrink-0 items-center rounded-[6px] border border-border px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground', className)}>
      {label}
    </span>
  );
}

/**
 * The clip's series on its own page: every part in order, where this one sits, and the line that points to
 * the next part. Parts post in order on each account, spaced apart, so the order shown is the order viewers see.
 */
export function SeriesPanel({ clip, onChanged }: { clip: ClipJob; onChanged: () => Promise<void> | void }) {
  const { token, notify, permissions } = useAuth();
  const { confirm, dialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const series = clip.series;
  if (!series || !clip.seriesPart) return null;

  async function takeApart() {
    if (!token || !series) return;
    const ok = await confirm({
      title: 'Take this series apart?',
      description: `The ${series.partCount} parts of "${series.title}" become single clips and stop waiting for each other. Their titles stay as they are.`,
      confirmLabel: 'Take apart',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const res = await apiRequest(`/api/v1/series/${series.id}`, { token, method: 'DELETE' });
      if (res.ok) {
        notify('The series was taken apart.', 'success');
        await onChanged();
      } else {
        notify(typeof res.json.error === 'string' ? res.json.error : 'The series could not be taken apart. Try again.', 'error');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="clip-series" className="space-y-4 rounded-lg border border-border bg-card p-5 text-sm">
      <div className="space-y-1">
        <h2 id="clip-series" className="font-display text-sm font-semibold">Part {clip.seriesPart} of {series.partCount}</h2>
        <p className="text-xs text-muted-foreground">{series.title}</p>
      </div>
      {series.clips && series.clips.length > 0 && (
        <ol className="divide-y divide-border border-y border-border">
          {series.clips.map((part) => {
            const current = part.id === clip.id;
            return (
              <li key={part.id} className="flex items-center gap-3 py-2">
                {/* Every part shares the series title shown above, so the row names the part alone. */}
                {current ? (
                  <span aria-current="true" className="min-w-0 flex-1 truncate font-medium">Part {part.seriesPart}</span>
                ) : (
                  <Link href={`/clips/${part.id}`} title={part.title} className="min-w-0 flex-1 truncate hover:text-primary hover:underline">Part {part.seriesPart}</Link>
                )}
                <span className="shrink-0 text-xs text-muted-foreground">{current ? 'This clip' : humanize(part.approvalStatus)}</span>
              </li>
            );
          })}
        </ol>
      )}
      {clip.seriesTeaser && (
        <p className="text-xs text-muted-foreground">
          The caption ends with: <span className="text-foreground">{clip.seriesTeaser}</span>
        </p>
      )}
      <p className="text-xs text-muted-foreground">Parts post in order on each account, spaced apart, so viewers meet them in this order.</p>
      {permissions.includes('clip.edit') && (
        <Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" disabled={busy} onClick={() => void takeApart()}>
          {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />} Take series apart
        </Button>
      )}
      {dialog}
    </section>
  );
}

/**
 * Groups one recording's connected clips into numbered series. Clips already in a series stay as they are,
 * so it is safe to use again after more clips are made.
 */
export function GroupSeriesButton({ videoId, onChanged, className }: { videoId: string; onChanged?: () => Promise<void> | void; className?: string }) {
  const { token, notify, permissions } = useAuth();
  const [busy, setBusy] = useState(false);
  if (!permissions.includes('clip.edit')) return null;

  async function group() {
    if (!token) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ series: { parts: unknown[] }[] }>(`/api/v1/monitor/videos/${videoId}/series`, { token, method: 'POST' });
      if (!res.ok || !res.json.data) {
        notify(typeof res.json.error === 'string' ? res.json.error : 'The clips could not be grouped. Try again.', 'error');
        return;
      }
      const made = res.json.data.series;
      const parts = made.reduce((sum, s) => sum + s.parts.length, 0);
      notify(made.length
        ? `${parts} clips are now ${made.length === 1 ? 'one series' : `${made.length} series`}. Parts post in order.`
        : 'No connected clips to group. Each clip stays on its own.', made.length ? 'success' : 'info');
      if (made.length) await onChanged?.();
    } finally {
      setBusy(false);
    }
  }

  return (
    <button type="button" onClick={() => void group()} disabled={busy}
      title="Group clips that continue the same story into Part 1, 2, 3"
      className={cn('inline-flex h-8 items-center gap-1.5 rounded-lg bg-secondary px-3 text-xs font-medium text-secondary-foreground transition-colors hover:bg-secondary/70 disabled:opacity-40', className)}>
      {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Group into series
    </button>
  );
}
