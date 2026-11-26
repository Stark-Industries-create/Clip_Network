'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Check } from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

/**
 * The path from an empty workspace to clips posting on their own: tag a creator, connect where clips
 * post, route the creator to those accounts, then approve the first clips. Shown on the dashboard until
 * every step is done; the next step links to where it is done.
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
  const steps = [
    { done: counts.creators > 0, label: 'Add a creator', detail: 'Paste their Twitch, YouTube or Kick channel. New broadcasts are clipped automatically.', href: '/creators', action: 'Add creator' },
    { done: counts.accounts > 0, label: 'Connect where clips post', detail: 'TikTok, YouTube Shorts, Instagram, Facebook or X.', href: '/social-accounts', action: 'Connect accounts' },
    { done: counts.routes > 0, label: 'Choose where each creator posts', detail: 'One posting rule per account; a clip goes to all of them at once.', href: '/routes', action: 'Set posting rules' },
    { done: clipsReady > 0, label: 'Get your first clips', detail: 'They appear after the next broadcast, or clip an older recording from Livestreams.', href: '/livestreams', action: 'Open Livestreams' },
    { done: approved > 0, label: 'Approve clips to post them', detail: 'Approved clips go to every connected account for that creator.', href: '/approvals', action: 'Open approvals' },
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
            <span aria-hidden className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[10px] ${
              step.done ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground'}`}>
              {step.done ? <Check className="h-3 w-3" /> : index + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className={`text-sm ${step.done ? 'text-muted-foreground line-through' : 'font-medium'}`}>
                {step.label}<span className="sr-only">{step.done ? ' (done)' : ''}</span>
              </p>
              {step === next && <p className="text-xs text-muted-foreground">{step.detail}</p>}
            </div>
            {step === next && (
              <Link href={step.href} className="shrink-0 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground">{step.action}</Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
