'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Zap } from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { quotaLeft, resetDay, upgradeHref } from '@/lib/upgrade';
import { cn } from '@/lib/utils';
import { length } from '@/components/replay-length';

type Usage = { analysisHoursUsed: number; monthlyAnalysisHours: number };

/**
 * Top-right on every page: what is left this month, clips or hours, whichever runs out first, and an Upgrade button that
 * opens the plans. On the biggest plan there is nothing to upgrade to, so the amount shows only from the last fifth.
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
  const [amount, words] = left.scarce === 'hours' && left.hours !== null
    ? [left.hours > 0 ? length(left.hours * 3600) : '0 min', 'of video left']
    : [String(left.clips), `clip${left.clips === 1 ? '' : 's'} left`];
  const canUpgrade = workspace.planTier !== 'ENTERPRISE';
  return (
    <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
      {/* Quiet until a fifth or less is left, then amber. The pill opens the usage page. */}
      {(left.low || canUpgrade) && <Link
        href="/settings/usage"
        className={cn(
          'inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium tabular-nums outline-none sm:px-3',
          'transition-all duration-150 ease-out motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ring',
          // A phone's header has room for it only when it matters.
          !left.low && 'hidden sm:inline-flex',
          left.low ? 'border-warning/50 bg-warning/10 text-warning hover:bg-warning/15'
            : 'border-transparent text-muted-foreground hover:bg-secondary hover:text-foreground',
        )}
        title={`Your limits reset on ${resetDay()}`}
      >
        <Zap className="h-3.5 w-3.5" aria-hidden />
        {amount}
        {/* Phones show the amount alone; the words are still read out. */}
        <span className="sr-only sm:not-sr-only">{words}</span>
      </Link>}
      {canUpgrade && (
        // Lime is kept for the one main action of each page, so Upgrade never takes it. When the month's clips
        // run low it gets a solid white fill (the app's "selected" weight) so it still stands out from the header.
        <Link
          href={workspace.limitsRestricted ? '/settings/billing' : upgradeHref(workspace.planTier)}
          className={cn(
            'inline-flex h-8 items-center rounded-full border px-3 text-xs font-semibold outline-none transition-colors duration-150 ease-out motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:px-3.5',
            left.low
              ? 'border-foreground bg-foreground text-background hover:bg-foreground/90'
              : 'border-border text-foreground hover:border-foreground/40 hover:bg-secondary',
          )}
        >
          {workspace.limitsRestricted ? 'Open billing' : 'Upgrade'}
        </Link>
      )}
    </div>
  );
}
