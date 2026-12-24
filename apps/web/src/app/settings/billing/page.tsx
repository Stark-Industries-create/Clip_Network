'use client';

import React, { useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, Gauge } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsFrame } from '@/components/layout/SettingsTabs';
import { useAuth } from '@/components/providers/AuthProvider';
import { BillingView } from '@/components/SaasAccountViews';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';

export default function SettingsBillingPage() {
  const { token, user, workspace, plans, refreshSession, notify } = useAuth();
  const router = useRouter();
  // Someone who picked a paid plan before signing up comes here before onboarding: once Creem takes the
  // payment, carry on to the first clip (the plan itself updates when the webhook lands).
  const firstVisit = Boolean(user && !user.onboardingCompleted);
  const onPaid = useCallback(() => {
    if (firstVisit) window.setTimeout(() => router.push('/onboarding'), 2500);
  }, [firstVisit, router]);

  return (
    <AppShell
      title="Plan & billing"
      subtitle="Your plan, what each plan includes, and your invoices."
      actions={
        <Button size="sm" variant="ghost" asChild>
          <Link href="/settings/usage"><Gauge className="mr-1.5 h-3.5 w-3.5" aria-hidden /> See usage</Link>
        </Button>
      }
    >
      <SettingsFrame>
      {firstVisit && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-sm">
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
        // Same parts as the loaded page: the current plan panel, the Plans section, the invoice panel.
        <SkeletonRegion label="Loading billing" className="space-y-10">
          <div className="overflow-hidden rounded-lg border border-border">
            <div className="flex items-center justify-between gap-4 border-b border-border px-5 py-3">
              <div className="space-y-1.5"><Skeleton className="h-4 w-44" /><Skeleton className="h-3 w-28" /></div>
              <Skeleton className="h-8 w-40" />
            </div>
            <div className="space-y-2 p-5"><Skeleton className="h-4 w-full" /><Skeleton className="h-2.5 w-full rounded-full" /></div>
          </div>
          <div className="space-y-4">
            <div className="border-b border-border pb-2.5"><Skeleton className="h-6 w-20" /></div>
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-64 rounded-xl" />)}
            </div>
          </div>
          <div className="overflow-hidden rounded-lg border border-border">
            <div className="border-b border-border px-5 py-3"><Skeleton className="h-4 w-32" /></div>
            <div className="p-5"><Skeleton className="h-4 w-48" /></div>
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
      </SettingsFrame>
    </AppShell>
  );
}
