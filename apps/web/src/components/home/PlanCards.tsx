import React from 'react';
import { streamHoursLabel } from '@/components/home/plan-hours';
import type { PlanDef } from '@/lib/saas-types';
import { cn } from '@/lib/utils';

/**
 * The four plans side by side, on the home and pricing pages: price, who it is for, the hours that decide the
 * plan, the three other limits, one button. Everything else is in the comparison table on the pricing page.
 */
export function PlanCards({ plans, action, badge }: {
  plans: PlanDef[];
  action: (plan: PlanDef) => React.ReactNode;
  /** Replaces "Recommended" on one plan, such as the one the visitor is on. */
  badge?: (plan: PlanDef) => string | null;
}) {
  return (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {plans.map((p) => {
        const label = badge?.(p) ?? (p.highlighted ? 'Recommended' : null);
        return (
          <li key={p.id} className={cn('flex flex-col gap-5 rounded-lg border bg-card p-6', p.highlighted ? 'border-foreground' : 'border-border')}>
            <div className="space-y-1.5">
              <div className="flex min-h-6 items-center justify-between gap-2">
                <h3 className="font-display text-lg font-semibold">{p.name}</h3>
                {label && <span className="rounded-sm bg-foreground px-2 py-0.5 text-xs font-semibold text-background">{label}</span>}
              </div>
              <p className="text-sm text-muted-foreground lg:min-h-10">{p.tagline}</p>
            </div>
            <p className="tabular-nums">
              <span className="font-display text-4xl font-bold">${p.priceMonthlyUsd}</span>
              <span className="text-sm text-muted-foreground"> a month</span>
            </p>
            <ul className="space-y-1.5 border-t border-border pt-5 text-sm tabular-nums text-muted-foreground">
              <li className="text-base font-semibold text-foreground">{streamHoursLabel(p.id)}</li>
              <li>{p.monthlyClipLimit.toLocaleString('en-US')} clips</li>
              <li>{p.maxCreators} creators</li>
              <li>{p.maxSocialAccounts} social accounts</li>
            </ul>
            <div className="mt-auto">{action(p)}</div>
          </li>
        );
      })}
    </ul>
  );
}
