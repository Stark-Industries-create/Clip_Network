'use client';

import React from 'react';
import Link from 'next/link';
import { useAuth } from '@/components/providers/AuthProvider';
import { checkoutHref } from '@/lib/upgrade';

/** Whether this workspace's plan works by itself: watching channels, Autopilot, posts at a set time. */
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
