'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsFrame } from '@/components/layout/SettingsTabs';
import { PageStack, Section, StatStrip, type Stat } from '@/components/ui/section';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { Progress } from '@/components/ui/progress';
import { PLANS_HREF } from '@/lib/upgrade';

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
  const meters: Array<{ label: string; href: string; group: 'month' | 'workspace'; used: number; limit: number }> = [
    {
      label: 'Clips this month',
      href: '/clips',
      group: 'month',
      used: workspace?.clipsUsedThisPeriod ?? 0,
      limit: workspace?.monthlyClipLimit ?? 10,
    },
    {
      label: 'Stream hours analysed',
      href: '/sources',
      group: 'month',
      used: counts.analysisHours,
      limit: counts.analysisLimit || 1,
    },
    ...(workspace?.hdClips ? [{
      label: 'Clips in full HD', href: '/clips', group: 'month' as const,
      used: workspace.hdClips.limit - workspace.hdClips.left, limit: workspace.hdClips.limit,
    }] : []),
    {
      label: 'Creators',
      href: '/creators',
      group: 'workspace',
      used: counts.creators,
      limit: workspace?.limits?.maxCreators ?? limitsPlan?.maxCreators ?? 5,
    },
    {
      label: 'Connected social accounts',
      href: '/social-accounts',
      group: 'workspace',
      used: counts.accounts,
      limit: workspace?.limits?.maxSocialAccounts ?? limitsPlan?.maxSocialAccounts ?? 1,
    },
    {
      label: 'Active API keys',
      href: '/settings/api-keys',
      group: 'workspace',
      used: counts.keys,
      limit: workspace?.limits?.apiKeysAllowed ?? limitsPlan?.apiKeysAllowed ?? 1,
    },
  ];

  // Only meters at 80% or more get called out, and only with what the numbers say.
  const nearLimit = meters.some((m) => m.used / Math.max(1, m.limit) >= 0.8);

  return (
    <AppShell
      title="Usage"
      subtitle="What you have used this month against your plan."
      actions={
        <Button size="sm" variant={nearLimit ? 'default' : 'outline'} asChild>
          <Link href={PLANS_HREF}>Compare plans</Link>
        </Button>
      }
    >
      <SettingsFrame>
      <PageStack>
        <Section
          title="This month"
          description={currentPlan && (
            <>
              You are on the <span className="font-medium text-foreground">{currentPlan.name}</span> plan.
              {workspace?.limitsRestricted && ' Your payment is overdue, so Free limits apply until it is paid.'}
            </>
          )}
        >
          <StatStrip stats={meters.filter((m) => m.group === 'month').map(toStat)} />
        </Section>
        <Section title="Workspace limits">
          <StatStrip stats={meters.filter((m) => m.group === 'workspace').map(toStat)} />
        </Section>
      </PageStack>
      </SettingsFrame>
    </AppShell>
  );
}

/** One meter as a StatStrip cell: used against the limit, a bar, and a warning from 80%. */
function toStat(m: { label: string; href: string; used: number; limit: number }): Stat {
  const pct = Math.min(100, Math.round((m.used / Math.max(1, m.limit)) * 100));
  const status = pct >= 100 ? 'Limit reached' : pct >= 80 ? 'Almost at your limit' : null;
  return {
    label: m.label,
    href: m.href,
    value: (
      <>
        {m.used}
        <span className="font-mono text-xs font-normal text-muted-foreground"> / {m.limit.toLocaleString()} ({pct}%)</span>
      </>
    ),
    sub: (
      <>
        <Progress className="mt-1.5" label={m.label} value={pct} tone={pct >= 100 ? 'destructive' : pct >= 80 ? 'warning' : 'primary'} />
        {status && <span className={`mt-1 block ${pct >= 100 ? 'text-destructive' : 'text-warning'}`}>{status}</span>}
      </>
    ),
  };
}
