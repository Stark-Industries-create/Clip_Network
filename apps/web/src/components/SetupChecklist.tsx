'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

/**
 * The path from an empty workspace to clips posting: paste a channel (the box just above), connect where
 * clips post, then approve the first clip. Posting rules are made automatically when there is one creator;
 * the step to choose them only shows when the server could not (several creators and accounts). Shown on the
 * dashboard until every step is done; the next step links to where it is done.
 */
export function SetupChecklist({ clipsReady, approved }: { clipsReady: number; approved: number }) {
  const { token } = useAuth();
  const [counts, setCounts] = useState<{ creators: number; accounts: number; routes: number } | null>(null);

  useEffect(() => {
    if (!token) return;
    void Promise.all([
      apiRequest<unknown[]>('/api/v1/creators', { token }),
      apiRequest<unknown[]>('/api/v1/social-accounts', { token }),
      apiRequest<unknown[]>('/api/v1/routes', { token }),
    ]).then(([creators, accounts, routes]) => {
      if (!creators.ok || !accounts.ok || !routes.ok) return;
      setCounts({
        creators: creators.json.data?.length ?? 0, accounts: accounts.json.data?.length ?? 0, routes: routes.json.data?.length ?? 0,
      });
    }).catch(() => undefined);
  }, [token]);

  if (!counts) return null;
  const needsRules = counts.creators > 0 && counts.accounts > 0 && counts.routes === 0;
  const steps = [
    { done: counts.creators > 0, label: 'Paste a channel to clip', detail: 'Use the box above: a Twitch, YouTube or Kick channel link.', href: '#quick-start-link', action: 'Paste a channel' },
    { done: counts.accounts > 0, label: 'Connect where clips post', detail: 'TikTok, YouTube Shorts, Instagram Reels, Facebook Reels or X.', href: '/social-accounts', action: 'Connect an account' },
    ...(needsRules ? [{ done: false, label: 'Choose which creator posts where', detail: 'You have several creators or accounts, so pick which clips go to which account.', href: '/social-accounts', action: 'Set posting rules' }] : []),
    {
      done: approved > 0, label: 'Approve your first clip',
      detail: clipsReady > 0 ? 'Approved clips post to every account the creator posts to.' : 'Clips appear in the Approval queue as soon as the first ones are made.',
      href: '/approvals', action: 'Open Approval queue',
    },
  ];
  const remaining = steps.filter((step) => !step.done).length;
  if (remaining === 0) return null;
  const next = steps.find((step) => !step.done)!;

  return (
    <section aria-label="Get set up" className="rounded-lg border border-border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-sm font-semibold">Get set up</h2>
        <span className="text-xs text-muted-foreground">{steps.length - remaining} of {steps.length} done</span>
      </div>
      <ol className="space-y-2">
        {steps.map((step, index) => (
          <li key={step.label} className="flex items-start gap-3">
            <span aria-hidden className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[11px] ${
              step.done ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground'}`}>
              {step.done ? <Check className="h-3 w-3" /> : index + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className={`text-sm ${step.done ? 'text-muted-foreground line-through' : 'font-medium'}`}>
                {step.label}<span className="sr-only">{step.done ? ' (done)' : ''}</span>
              </p>
              {step === next && <p className="text-xs text-muted-foreground">{step.detail}</p>}
            </div>
            {step === next && (step.href.startsWith('#') ? (
              <Button size="sm" variant="secondary" className="shrink-0"
                onClick={() => document.getElementById(step.href.slice(1))?.focus()}>{step.action}</Button>
            ) : (
              <Button size="sm" variant="secondary" className="shrink-0" asChild><Link href={step.href}>{step.action}</Link></Button>
            ))}
          </li>
        ))}
      </ol>
    </section>
  );
}
