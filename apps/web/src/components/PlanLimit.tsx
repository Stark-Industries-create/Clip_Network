'use client';

import React from 'react';
import Link from 'next/link';
import { SAAS_PLANS } from '@clip-network/shared/client';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { rememberVideo, resetDay, upgradeHref } from '@/lib/upgrade';

const ORDER = ['FREE', 'STARTER', 'PRO', 'ENTERPRISE'] as const;

/** The plan after this workspace's own, or null on the biggest one and while a payment is overdue. */
export function useNextPlan() {
  const { workspace } = useAuth();
  const next = ORDER[ORDER.indexOf(workspace?.planTier ?? 'FREE') + 1];
  return next && !workspace?.limitsRestricted ? SAAS_PLANS[next] : null;
}

/**
 * A used-up limit, in place of the button it blocks: what ran out, the day it comes back, and one press to go on now.
 * The video is kept, so the page after the payment leads back to it.
 */
export function LimitReached({ what, videoPath }: { what: 'time' | 'clips'; videoPath: string }) {
  const { workspace } = useAuth();
  const next = useNextPlan();
  return (
    <div className="space-y-4">
      <div className="space-y-1 text-sm" role="status">
        <p className="font-medium">{what === 'time' ? 'You have used this month’s video time' : 'You have used this month’s clips'}</p>
        <p className="text-muted-foreground">
          {workspace?.limitsRestricted ? 'Your plan’s limits come back when your payment goes through.' : <>
            It resets on {resetDay()}.{next && <> {next.name} gives you {next.monthlyAnalysisHours} hours and {next.monthlyClipLimit.toLocaleString('en-US')} clips a month
            now, for ${next.priceMonthlyUsd}.</>}
          </>}
        </p>
      </div>
      <Button size="lg" className="w-full" asChild>
        <Link href={next ? upgradeHref(workspace?.planTier) : '/settings/billing'} onClick={() => rememberVideo(videoPath)}>
          {next ? `Get ${next.name}` : 'Open billing'}
        </Link>
      </Button>
    </div>
  );
}
