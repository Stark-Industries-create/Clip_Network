'use client';

import React from 'react';
import Link from 'next/link';
import { SAAS_PLANS } from '@clip-network/shared/client';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { checkoutHref } from '@/lib/upgrade';

/** Whether this workspace's plan clips new recordings of a channel by itself. */
export function useWatchingPlan() {
  const { workspace } = useAuth();
  return workspace?.watching !== false;
}

/** Whether this workspace's plan works by itself: Autopilot and posts at a set time. */
export function useAutomationPlan() {
  const { workspace } = useAuth();
  return workspace?.automation !== false;
}

/** Where someone whose plan has no automation gets it: Starter, or their own overdue payment. */
export function useAutomationHref() {
  const { workspace } = useAuth();
  return workspace?.limitsRestricted ? '/settings/billing' : checkoutHref('STARTER');
}

/** One quiet line where a paid control would be: what the plan adds, and the way to it. */
export function PlanOffer({ children }: { children: React.ReactNode }) {
  const { workspace } = useAuth();
  const href = useAutomationHref();
  return (
    <p className="text-xs leading-relaxed text-muted-foreground">
      {children}{' '}
      <Link href={href} className="whitespace-nowrap font-medium text-foreground underline underline-offset-2">
        {workspace?.limitsRestricted ? 'Open billing' : 'Get Starter'}
      </Link>
    </p>
  );
}

/** In place of the button that would use a style the plan does not have: whose it is, what else comes with it, one way on. */
export function StyleOffer({ name }: { name: string }) {
  const { workspace } = useAuth();
  const href = useAutomationHref();
  const overdue = workspace?.limitsRestricted;
  const { monthlyClipLimit, priceMonthlyUsd } = SAAS_PLANS.STARTER;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        <span className="font-medium text-foreground">{name} is part of Starter.</span>{' '}
        {overdue ? 'It comes back when your payment goes through.'
          : `You get every style, ${monthlyClipLimit} clips a month and automatic clipping for $${priceMonthlyUsd} a month.`}
      </p>
      <Button className="h-11 w-full" asChild><Link href={href}>{overdue ? 'Open billing' : 'Get Starter'}</Link></Button>
    </div>
  );
}
