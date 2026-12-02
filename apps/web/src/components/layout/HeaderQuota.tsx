'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Zap } from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { quotaLeft, upgradeHref } from '@/lib/upgrade';
import { cn } from '@/lib/utils';

type Usage = { analysisHoursUsed: number; monthlyAnalysisHours: number };

/**
 * Top-right on every page: clips and recorded hours left this month, and a direct Upgrade button
 * to the next plan's Paddle checkout (hidden on the biggest plan).
 */
export function HeaderQuota() {
  const { token, workspace } = useAuth();
  const pathname = usePathname();
  const [usage, setUsage] = useState<Usage | null>(null);

  useEffect(() => {
    if (!token) return;
    let live = true;
    void apiRequest<Usage>('/api/v1/workspace/automation', { token }).then((res) => {
      if (live && res.ok && res.json.data) setUsage(res.json.data);
    }).catch(() => { /* the clip count still shows */ });
    return () => { live = false; };
  }, [token, pathname]);

  if (!workspace) return null;
  const left = quotaLeft({ ...workspace, ...usage });
  const canUpgrade = workspace.planTier !== 'ENTERPRISE';
  return (
    <div className="flex items-center gap-2">
      <span
        className={cn(
          'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium tabular-nums',
          left.low ? 'border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300' : 'border-border bg-secondary/60',
        )}
        title="Left this month on your plan"
      >
        <Zap className="h-3.5 w-3.5" aria-hidden />
        {left.clips} clip{left.clips === 1 ? '' : 's'} left
        {left.hours != null && <span className="hidden sm:inline text-muted-foreground">· {left.hours} h</span>}
      </span>
      {canUpgrade && (
        <Link
          href={upgradeHref(workspace.planTier)}
          className="inline-flex h-8 items-center rounded-md bg-primary px-3 text-xs font-semibold text-primary-foreground hover:bg-primary/90"
        >
          Upgrade
        </Link>
      )}
    </div>
  );
}
