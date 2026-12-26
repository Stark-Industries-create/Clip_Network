'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Check } from 'lucide-react';
import { SAAS_PLANS } from '@clip-network/shared/client';
import { Segmented } from '@/components/admin/console/kit';
import { streamHoursLabel } from '@/components/home/plan-hours';
import { useNextPlan } from '@/components/PlanLimit';
import { useAuth } from '@/components/providers/AuthProvider';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { startCheckout } from '@/lib/checkout';
import { onClipWatched } from '@/lib/first-clip-offer';
import { onPlanLimit } from '@/lib/plan-limit';
import { onOpenPlans, plansLink, type PickerRequest } from '@/lib/plan-picker';
import { apiRequest } from '@/lib/saas-types';
import { yearlyPriceUsd, type BillingInterval, type PaidPlan } from '@/lib/upgrade';
import { cn } from '@/lib/utils';

const PAID: readonly PaidPlan[] = ['STARTER', 'PRO', 'ENTERPRISE'];
const INTERVALS: Array<{ value: BillingInterval; label: string }> = [{ value: 'month', label: 'Monthly' }, { value: 'year', label: 'Yearly' }];

interface Subscription { yearlyAvailable?: Partial<Record<PaidPlan, boolean>>; currentInterval?: BillingInterval | null; hasFinishedClip?: boolean }

/**
 * The plans over the page someone is on, mounted once by the app shell. Every link to the plans opens it (plansLink), and
 * so does anything the plan refuses (lib/plan-limit.ts) and the first clip watched to the end (lib/first-clip-offer.ts).
 * A plan's button goes straight to its checkout. Closing it leaves the page as it was.
 */
export function PlanPicker() {
  const { token, workspace, notify, refreshSession } = useAuth();
  const next = useNextPlan();
  const [request, setRequest] = useState<PickerRequest | null>(null);
  /** What the plan refused when there is no bigger plan to offer, or a payment is overdue. */
  const [refused, setRefused] = useState<string | null>(null);
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [interval, setInterval] = useState<BillingInterval>('month');
  const [starting, setStarting] = useState<PaidPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hasNext = useRef(false);
  hasNext.current = Boolean(next);
  const open = request !== null && next !== null;

  useEffect(() => {
    const show = (asked: PickerRequest) => { setError(null); setRequest(asked); };
    const stops = [
      onOpenPlans(show),
      onPlanLimit((message) => { if (hasNext.current) show({ reason: message }); else setRefused(message); }),
      onClipWatched(() => { if (hasNext.current) show({ title: 'Want more clips like this?' }); }),
    ];
    // Capture: the link's own onClick still runs (it may keep a video or close a dialog), and next/link stays on the page.
    const click = (event: MouseEvent) => {
      if (!hasNext.current || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest('a') : null;
      const asked = link && link.target !== '_blank' ? plansLink(link.href, window.location.origin) : null;
      if (!asked) return;
      event.preventDefault();
      show(asked);
    };
    // Back from the payment page without paying: the buttons work again.
    const back = (event: PageTransitionEvent) => { if (event.persisted) setStarting(null); };
    document.addEventListener('click', click, true);
    window.addEventListener('pageshow', back);
    return () => {
      stops.forEach((stop) => stop());
      document.removeEventListener('click', click, true);
      window.removeEventListener('pageshow', back);
    };
  }, []);

  useEffect(() => {
    if (!open || !token) return;
    let live = true;
    void apiRequest<Subscription>('/api/v1/billing/subscription', { token }).then((res) => {
      if (!live || !res.ok || !res.json.data) return;
      setSubscription(res.json.data);
      if (res.json.data.currentInterval) setInterval(res.json.data.currentInterval);
    }).catch(() => { /* monthly prices still show */ });
    return () => { live = false; };
  }, [open, token]);

  const close = () => { if (!starting) setRequest(null); };
  const subscribed = Boolean(workspace?.billingSubscriptionId) && workspace?.subscriptionStatus !== 'CANCELLED';
  const current = PAID.indexOf(workspace?.planTier as PaidPlan);
  const shown = PAID.slice(Math.max(0, current));
  const wanted = request?.plan && PAID.indexOf(request.plan) > current ? request.plan : next?.id;
  const yearly = subscription?.yearlyAvailable ?? {};

  async function choose(plan: PaidPlan) {
    setStarting(plan);
    setError(null);
    const result = await startCheckout(token, plan, interval === 'year' && yearly[plan] ? 'year' : 'month');
    if (result.kind === 'leaving') return;
    setStarting(null);
    if (result.kind !== 'changing') { setError(result.message); return; }
    setRequest(null);
    notify(result.message, 'success');
    // The plan follows once the payment provider confirms the change, usually within seconds.
    for (const delay of [0, 3000, 8000]) window.setTimeout(() => void refreshSession(), delay);
  }

  return (
    <>
      <Dialog
        open={open}
        onClose={close}
        className="max-w-4xl"
        title={request?.title ?? 'Upgrade your plan'}
        description={request?.reason && <p>{request.reason}</p>}
        footer={(
          <>
            <p className="mr-auto text-xs text-muted-foreground">
              {subscribed ? 'The price difference for the rest of this period is charged when you choose.' : 'Cancel any time. Money back within 14 days.'}
            </p>
            <Button variant="ghost" size="sm" onClick={close} disabled={starting !== null}>Not now</Button>
          </>
        )}
      >
        <div className="space-y-4">
          {Object.values(yearly).some(Boolean) && <Segmented label="Billing interval" value={interval} options={INTERVALS} onChange={setInterval} />}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <ul className={cn('grid gap-3', shown.length === 3 ? 'md:grid-cols-3' : 'md:grid-cols-2')}>
            {shown.map((id) => {
              const plan = SAAS_PLANS[id];
              const isCurrent = id === workspace?.planTier;
              const byYear = interval === 'year' && Boolean(yearly[id]);
              return (
                <li key={id} className={cn('flex-col gap-4 rounded-lg border p-4', isCurrent ? 'hidden md:flex' : 'flex', id === wanted ? 'border-foreground' : 'border-border')}>
                  <div className="space-y-1">
                    <h3 className="font-display text-base font-semibold">{plan.name}</h3>
                    <p className="tabular-nums">
                      <span className="font-display text-3xl font-bold">${(byYear ? yearlyPriceUsd(plan) : plan.priceMonthlyUsd).toLocaleString('en-US')}</span>
                      <span className="text-sm text-muted-foreground"> a {byYear ? 'year' : 'month'}</span>
                    </p>
                  </div>
                  <Button
                    className="w-full"
                    variant={id === wanted ? 'default' : 'outline'}
                    disabled={isCurrent || (starting !== null && starting !== id)}
                    pending={starting === id}
                    onClick={() => void choose(id)}
                  >
                    {isCurrent ? 'Your plan' : `${subscribed ? 'Change to' : 'Get'} ${plan.name}`}
                  </Button>
                  <ul className="space-y-1.5 text-sm tabular-nums text-muted-foreground">
                    {[streamHoursLabel(id), `${plan.monthlyClipLimit.toLocaleString('en-US')} clips a month`, ...plan.features].map((line, i) => (
                      <li key={line} className={cn('flex items-start gap-2', i < 2 && 'font-medium text-foreground')}>
                        <Check aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />{line}
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ul>
          {workspace?.planTier === 'FREE' && subscription?.hasFinishedClip === false && (
            <p className="text-sm text-muted-foreground">
              No finished clip yet? Free makes {workspace.monthlyClipLimit} a month, so you can check one before you pay.
            </p>
          )}
        </div>
      </Dialog>
      <Dialog
        open={refused !== null}
        onClose={() => setRefused(null)}
        title="This is over your plan"
        description={<p>{refused}</p>}
        footer={(
          <>
            <Button variant="ghost" size="sm" onClick={() => setRefused(null)}>Not now</Button>
            <Button size="sm" asChild><Link href="/settings/billing" onClick={() => setRefused(null)}>Open billing</Link></Button>
          </>
        )}
      />
    </>
  );
}
