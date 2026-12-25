'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { SAAS_PLANS } from '@clip-network/shared/client';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { useAuth } from '@/components/providers/AuthProvider';
import { onPlanLimit } from '@/lib/plan-limit';
import { upgradeHref } from '@/lib/upgrade';

const ORDER = ['FREE', 'STARTER', 'PRO', 'ENTERPRISE'] as const;

/**
 * Opens when the plan refuses something the person just tried (lib/plan-limit.ts): what stopped it, what the next plan
 * gives, and one button straight to its checkout. Closing it leaves the page as it was.
 */
export function UpgradePrompt() {
  const { workspace } = useAuth();
  const [reason, setReason] = useState<string | null>(null);
  useEffect(() => onPlanLimit(setReason), []);
  const overdue = workspace?.limitsRestricted;
  const nextId = ORDER[ORDER.indexOf(workspace?.planTier ?? 'FREE') + 1];
  const next = nextId && !overdue ? SAAS_PLANS[nextId] : null;
  const close = () => setReason(null);
  return (
    <Dialog
      open={reason !== null}
      onClose={close}
      title={next ? `Do this with ${next.name}` : 'This is over your plan'}
      description={(
        <div className="space-y-2">
          <p>{reason}</p>
          {next && (
            <p className="text-foreground">
              {next.name} is ${next.priceMonthlyUsd} a month: {next.monthlyClipLimit.toLocaleString('en-US')} clips, {next.monthlyAnalysisHours.toLocaleString('en-US')} hours of video
              {next.id === 'STARTER' && ', full HD with no watermark and automatic clipping'}. Money back within 14 days.
            </p>
          )}
        </div>
      )}
      footer={(
        <>
          <Button variant="ghost" size="sm" onClick={close}>Not now</Button>
          <Button size="sm" asChild>
            <Link href={next ? upgradeHref(workspace?.planTier) : '/settings/billing'} onClick={close}>{next ? `Get ${next.name}` : 'Open billing'}</Link>
          </Button>
        </>
      )}
    />
  );
}
