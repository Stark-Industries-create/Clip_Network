'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Panel } from '@/components/ui/section';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

/**
 * The path from an empty workspace to clips posting: paste a channel (the box just above), then approve the
 * first clip. Connecting where clips post is asked for at approve time, in the Approval queue. Posting rules are made automatically when there is one creator;
 * the step to choose them only shows when the server could not (several creators and accounts). Shown on the
 * dashboard until every step is done; the next step links to where it is done.
 */
export function SetupChecklist({ clipsReady, approved }: { clipsReady: number; approved: number }) {
  const { token } = useAuth();
  const [counts, setCounts] = useState<{ creators: number; accounts: number; routes: number } | null>(null);

  useEffect(() => {
    if (!token) return;
    void Promise.all([
      // Shared with the rest of Home through the 10 s cache, so the page asks for each once.
      apiRequest<unknown[]>('/api/v1/creators', { token, cache: true }),
      apiRequest<unknown[]>('/api/v1/social-accounts', { token, cache: true }),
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
  // The workspace itself counts as the first step, already done: a path that has started is one people finish
  // (goal-gradient), and it is true. A step without an action is one the app is doing for the person.
  const steps: { done: boolean; label: string; detail: string; href?: string; action?: string }[] = [
    { done: true, label: 'Create your workspace', detail: '' },
    { done: counts.creators > 0, label: 'Paste a channel to clip', detail: 'Use the box above: a Twitch, YouTube or Kick channel link.', href: '#quick-start-link', action: 'Paste a channel' },
    ...(needsRules ? [{ done: false, label: 'Choose which creator posts where', detail: 'You have several creators or accounts, so pick which clips go to which account.', href: '/social-accounts', action: 'Set posting rules' }] : []),
    {
      done: clipsReady > 0 || approved > 0, label: 'Get your first clips',
      detail: 'Clip Network is finding the best moments in the latest broadcast. They show up here in a few minutes.',
    },
    {
      done: approved > 0, label: 'Approve your first clip',
      detail: clipsReady > 0 ? 'Approved clips post to every account the creator posts to.' : 'Clips appear in the Approval queue as soon as the first ones are made.',
      href: '/approvals', action: 'Open Approval queue',
    },
  ];
  const remaining = steps.filter((step) => !step.done).length;
  if (remaining === 0) return null;
  const next = steps.find((step) => !step.done)!;
  const done = steps.length - remaining;

  return (
    <Panel title="Get set up" count={`${done} of ${steps.length} done`} bodyClassName="space-y-4 px-5 py-4">
      <div role="meter" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done}
        className="h-1.5 overflow-hidden rounded-full bg-secondary">
        <div className="h-full rounded-full bg-foreground/75 transition-[width] duration-500 ease-out motion-reduce:transition-none"
          style={{ width: `${(done / steps.length) * 100}%` }} />
      </div>
      <ol className="space-y-2">
        {steps.map((step, index) => (
          <li key={step.label} className="flex items-start gap-3">
            <span aria-hidden className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-xs ${
              step.done ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground'}`}>
              {step.done ? <Check className="h-3 w-3" /> : index + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className={`text-sm ${step.done ? 'text-muted-foreground line-through' : 'font-medium'}`}>
                {step.label}<span className="sr-only">{step.done ? ' (done)' : ''}</span>
              </p>
              {step === next && step.detail && <p className="text-xs text-muted-foreground">{step.detail}</p>}
            </div>
            {step === next && step.href && step.action && (step.href.startsWith('#') ? (
              <Button size="sm" variant="secondary" className="shrink-0"
                onClick={() => document.getElementById(step.href!.slice(1))?.focus()}>{step.action}</Button>
            ) : (
              <Button size="sm" variant="secondary" className="shrink-0" asChild><Link href={step.href}>{step.action}</Link></Button>
            ))}
          </li>
        ))}
      </ol>
    </Panel>
  );
}
