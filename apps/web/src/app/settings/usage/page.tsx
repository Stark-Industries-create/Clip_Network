'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsTabs } from '@/components/layout/SettingsTabs';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

export default function SettingsUsagePage() {
  const { token, workspace, plans } = useAuth();
  const [counts, setCounts] = useState({ creators: 0, accounts: 0, keys: 0, analysisHours: 0, analysisLimit: 0 });

  useEffect(() => {
    if (!token) return;
    void Promise.all([
      apiRequest<unknown[]>('/api/v1/creators', { token }),
      apiRequest<unknown[]>('/api/v1/social-accounts', { token }),
      apiRequest<Array<{ revokedAt?: string | null }>>('/api/v1/api-keys', { token }),
      apiRequest<{ analysisHoursUsed: number; monthlyAnalysisHours: number }>('/api/v1/workspace/automation', { token }),
    ]).then(([c, a, k, auto]) => {
      setCounts({
        creators: c.json.data?.length ?? 0,
        accounts: a.json.data?.length ?? 0,
        keys: (k.json.data ?? []).filter((x) => !x.revokedAt).length,
        analysisHours: auto.json.data?.analysisHoursUsed ?? 0,
        analysisLimit: auto.json.data?.monthlyAnalysisHours ?? 0,
      });
    });
  }, [token]);

  const currentPlan = plans.find((p) => p.id === workspace?.planTier);
  // Caps come from the plan that applies now: Free while a lapsed paid plan is overdue.
  const limitsPlan = plans.find((p) => p.id === (workspace?.limitsPlanTier ?? workspace?.planTier)) ?? currentPlan;
  const meters = [
    {
      label: 'Clips this month',
      used: workspace?.clipsUsedThisPeriod ?? 0,
      limit: workspace?.monthlyClipLimit ?? 10,
    },
    {
      label: 'Stream hours analysed',
      used: counts.analysisHours,
      limit: counts.analysisLimit || 1,
    },
    {
      label: 'Creators',
      used: counts.creators,
      limit: limitsPlan?.maxCreators ?? 2,
    },
    {
      label: 'Connected social accounts',
      used: counts.accounts,
      limit: limitsPlan?.maxSocialAccounts ?? 2,
    },
    {
      label: 'Active developer keys',
      used: counts.keys,
      limit: limitsPlan?.apiKeysAllowed ?? 1,
    },
  ];

  // Only meters at 80% or more get called out, and only with what the numbers say.
  const nearLimit = meters.some((m) => m.used / Math.max(1, m.limit) >= 0.8);

  return (
    <AppShell
      title="Usage"
      subtitle="What you have used this month against your plan."
      breadcrumb="SETTINGS / USAGE"
      actions={
        <Button size="sm" variant={nearLimit ? 'default' : 'outline'} asChild>
          <Link href="/settings/billing">Compare plans</Link>
        </Button>
      }
    >
      <SettingsTabs />
      {currentPlan && (
        <p className="mb-3 text-xs text-muted-foreground">
          You are on the <span className="font-medium text-foreground">{currentPlan.name}</span> plan.
          {workspace?.limitsRestricted && ' Your payment is overdue, so Free limits apply until it is paid.'}
        </p>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        {meters.map((m) => {
          const pct = Math.min(100, Math.round((m.used / Math.max(1, m.limit)) * 100));
          const status = pct >= 100 ? 'Limit reached' : pct >= 80 ? 'Almost at your limit' : null;
          return (
            <div key={m.label} className="space-y-2.5 rounded-xl border border-border bg-card/60 p-4">
              <div className="flex items-center justify-between gap-3 text-xs">
                <span className="font-medium">{m.label}</span>
                <span className="font-mono tabular-nums text-muted-foreground">
                  {m.used} / {m.limit.toLocaleString()} ({pct}%)
                </span>
              </div>
              <div
                className="h-2 w-full overflow-hidden rounded-full bg-secondary"
                role="progressbar" aria-label={m.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}
              >
                <div
                  className={`h-full transition-[width] duration-150 ease-out motion-reduce:transition-none ${pct >= 100 ? 'bg-destructive' : pct >= 80 ? 'bg-warning' : 'bg-primary'}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
              {status && <p className={`text-[11px] ${pct >= 100 ? 'text-destructive' : 'text-warning'}`}>{status}</p>}
            </div>
          );
        })}
      </div>
    </AppShell>
  );
}
