'use client';

import React from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsTabs } from '@/components/layout/SettingsTabs';
import { useAuth } from '@/components/providers/AuthProvider';
import { BillingView } from '@/components/SaasAccountViews';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';

export default function SettingsBillingPage() {
  const { token, workspace, plans, refreshSession, notify } = useAuth();

  return (
    <AppShell
      title="Billing & plans"
      subtitle="Choose a plan, pay through Paddle and see your invoices."
      breadcrumb="SETTINGS / BILLING"
    >
      <SettingsTabs />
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
        />
      )}
    </AppShell>
  );
}
