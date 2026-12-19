'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Zap } from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { quotaLeft, upgradeHref } from '@/lib/upgrade';
import { cn } from '@/lib/utils';

type Usage = { analysisHoursUsed: number; monthlyAnalysisHours: number };

/**
 * Top-right on every page: a direct Upgrade button to the next plan's checkout (hidden on the biggest plan), and,
 * once a fifth or less of the month is left, the clips and recorded hours still left.
 */
export function HeaderQuota() {
  const { token, workspace } = useAuth();
  const pathname = usePathname();
  const [usage, setUsage] = useState<Usage | null>(null);

  useEffect(() => {
    if (!token) return;
    let live = true;
    void apiRequest<Usage>('/api/v1/workspace/automation', { token, cache: true }).then((res) => {
      if (live && res.ok && res.json.data) setUsage(res.json.data);
    }).catch(() => { /* the clip count still shows */ });
    return () => { live = false; };
  }, [token, pathname]);

  if (!workspace) return null;
  const left = quotaLeft({ ...workspace, ...usage });
  const canUpgrade = workspace.planTier !== 'ENTERPRISE';
  return (
    <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
      {/* Only when the month runs low (a fifth or less left): the rest of the time the numbers live on the usage
          page, and the header stays quiet. The pill opens that page. */}
      {left.low && <Link
        href="/settings/usage"
        className={cn(
          'inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium tabular-nums outline-none sm:px-3',
          'transition-all duration-150 ease-out motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ring',
          left.low
            ? 'border-warning/50 bg-warning/10 text-warning hover:bg-warning/15'
            : 'border-border bg-secondary/60 hover:border-accent/50 hover:bg-secondary',
        )}
        title="Left this month on your plan"
      >
        <Zap className={cn('h-3.5 w-3.5', !left.low && 'text-foreground dark:text-accent')} aria-hidden />
        {left.clips}
        {/* Phones show the number alone; the words are still read out. */}
        <span className="sr-only sm:not-sr-only">{` clip${left.clips === 1 ? '' : 's'} left`}</span>
        {left.hours != null && <span className="hidden sm:inline text-muted-foreground">· {left.hours} h</span>}
      </Link>}
      {canUpgrade && (
        // Lime is kept for the one main action of each page, so Upgrade never takes it. When the month's clips
        // run low it gets a solid white fill (the app's "selected" weight) so it still stands out from the header.
        <Link
          href={upgradeHref(workspace.planTier)}
          className={cn(
            'inline-flex h-8 items-center rounded-full border px-3 text-xs font-semibold outline-none transition-colors duration-150 ease-out motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:px-3.5',
            left.low
              ? 'border-foreground bg-foreground text-background hover:bg-foreground/90'
              : 'border-border text-foreground hover:border-foreground/40 hover:bg-secondary',
          )}
        >
          Upgrade
        </Link>
      )}
    </div>
  );
}
