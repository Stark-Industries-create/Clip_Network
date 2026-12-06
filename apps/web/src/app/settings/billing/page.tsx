'use client';

import React, { useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, Gauge } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsTabs } from '@/components/layout/SettingsTabs';
import { useAuth } from '@/components/providers/AuthProvider';
import { BillingView } from '@/components/SaasAccountViews';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';

export default function SettingsBillingPage() {
  const { token, user, workspace, plans, refreshSession, notify } = useAuth();
  const router = useRouter();
  // Someone who picked a paid plan before signing up comes here before onboarding: once Paddle takes the
  // payment, carry on to the first clip (the plan itself updates when the webhook lands).
  const firstVisit = Boolean(user && !user.onboardingCompleted);
  const onPaid = useCallback(() => {
    if (firstVisit) window.setTimeout(() => router.push('/onboarding'), 2500);
  }, [firstVisit, router]);

  return (
    <AppShell
      title="Plan & billing"
      subtitle="Your plan, what each plan includes, and your invoices."
      breadcrumb="SETTINGS / BILLING"
      actions={
        <Button size="sm" variant="ghost" asChild>
          <Link href="/settings/usage"><Gauge className="mr-1.5 h-3.5 w-3.5" aria-hidden /> See usage</Link>
        </Button>
      }
    >
      <SettingsTabs />
      {firstVisit && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-sm">
          <span>
            {workspace && workspace.planTier !== 'FREE'
              ? 'Your plan is active. Next, make your first clip.'
              : 'Your workspace is ready. Pay for your plan here, or start on Free and upgrade later.'}
          </span>
          <Button size="sm" variant="outline" asChild>
            <Link href="/onboarding">Make your first clip <ArrowRight className="ml-1.5 h-3.5 w-3.5" aria-hidden /></Link>
          </Button>
        </div>
      )}
      {!(token && workspace) && (
        <SkeletonRegion label="Loading billing" className="space-y-6">
          <Skeleton className="h-44 w-full rounded-xl" />
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-64 rounded-xl" />)}
          </div>
        </SkeletonRegion>
      )}
      {token && workspace && (
        <BillingView
          token={token}
          workspace={workspace}
          plans={plans}
          onWorkspaceUpdated={refreshSession}
          onNotify={(m) => notify(m, 'success')}
          onError={(m) => notify(m, 'error')}
          onPaid={onPaid}
        />
      )}
    </AppShell>
  );
}
