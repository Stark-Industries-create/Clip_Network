'use client';

import { streamHoursLabel } from '@/components/home/plan-hours';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Check,
  Loader2,
  TriangleAlert,
} from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { PageStack, Panel, Section, StatStrip } from '@/components/ui/section';
import { Input, Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SkeletonRegion, SkeletonTiles } from '@/components/ui/skeleton';
import { Segmented } from '@/components/admin/console/kit';
import { Badge } from '@/components/ui/badge';
import { StatusBadge } from '@/components/ui/status-badge';
import {
  apiRequest,
  type InvoiceItem,
  type PlanDef,
  type SaasWorkspace,
  type SupportTicketItem,
} from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { forgetVideo, rememberedVideo,
  CANCEL_REASONS, parsePlanParam, yearlyPriceUsd, type BillingInterval, type CancelReason,
} from '@/lib/upgrade';
import { Dialog, useConfirm } from '@/components/ui/dialog';
import { startCheckout } from '@/lib/checkout';
import { openPlans } from '@/lib/plan-picker';

/** What the workspace got this billing period (from /api/v1/billing/subscription). Views are null until measured. */
interface PeriodUsage { periodStart: string; clipsMade: number; clipsPosted: number; views: number | null }
type PaidTierFlags = Partial<Record<PlanDef['id'], boolean>>;

const INTERVAL_OPTIONS: Array<{ value: BillingInterval; label: string }> = [
  { value: 'month', label: 'Monthly' },
  { value: 'year', label: 'Yearly' },
];

const formatCount = (n: number) => n.toLocaleString('en-US');

interface BillingViewProps {
  token: string;
  workspace: SaasWorkspace;
  plans: PlanDef[];
  onWorkspaceUpdated: () => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
  /** Called once the customer is back from a paid checkout (the plan follows when the webhook lands). */
  onPaid?: () => void;
}

export function BillingView({
  token,
  workspace,
  plans,
  onWorkspaceUpdated,
  onNotify,
  onError,
  onPaid,
}: BillingViewProps) {
  const [invoices, setInvoices] = useState<InvoiceItem[]>([]);
  const [yearlyAvailable, setYearlyAvailable] = useState<PaidTierFlags>({});
  /** How the current subscription bills; null when unknown or on Free. */
  const [currentInterval, setCurrentInterval] = useState<BillingInterval | null>(null);
  const [billingInterval, setBillingInterval] = useState<BillingInterval>('month');
  /** undefined while loading, null when the numbers could not be loaded. */
  const [usage, setUsage] = useState<PeriodUsage | null | undefined>(undefined);
  /** Whether a clip of theirs has ever finished: undefined while loading, null when it could not be read. */
  const [finishedClip, setFinishedClip] = useState<boolean | null | undefined>(undefined);
  /** An upgrade link brought them here before their first clip: the plans are shown instead of the checkout. */
  const [clipFirst, setClipFirst] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState<CancelReason | null>(null);
  const [cancelNote, setCancelNote] = useState('');
  const [busy, setBusy] = useState(false);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [portalHint, setPortalHint] = useState<string | null>(null);
  /** Back from Creem's checkout: waiting for the payment to be confirmed, confirmed, slow, or not paid. */
  const [returned, setReturned] = useState<'confirming' | 'slow' | 'declined' | null>(null);

  const loadBilling = useCallback(async () => {
    const res = await apiRequest<{
      invoices: InvoiceItem[]; yearlyAvailable?: PaidTierFlags; currentInterval?: BillingInterval | null; periodUsage?: PeriodUsage; hasFinishedClip?: boolean;
    }>('/api/v1/billing/subscription', {
      token,
    });
    if (res.ok && res.json.data) {
      const data = res.json.data;
      setInvoices(data.invoices);
      setYearlyAvailable(data.yearlyAvailable ?? {});
      setCurrentInterval(data.currentInterval ?? null);
      setUsage(data.periodUsage ?? null);
      setFinishedClip(data.hasFinishedClip ?? null);
    } else {
      setUsage(null);
      setFinishedClip((known) => known ?? null);
    }
  }, [token]);

  useEffect(() => {
    void loadBilling();
  }, [loadBilling]);

  // The plan can change elsewhere (admin override, payment webhook), so reload it when Billing opens.
  useEffect(() => {
    void onWorkspaceUpdated();
    // Only on mount: the parent passes a new callback on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** After a payment the webhook can land a few seconds later: refresh now and twice more. */
  const refreshAfterPayment = useCallback(() => {
    void onWorkspaceUpdated().then(loadBilling);
    for (const delay of [3000, 8000]) window.setTimeout(() => void onWorkspaceUpdated().then(loadBilling), delay);
  }, [loadBilling, onWorkspaceUpdated]);

  // Creem's checkout sends the customer back here with ?paid=1 once they have paid (and adds its own IDs).
  // The plan changes when Creem's webhook lands, usually within seconds: show that, and check until it has.
  const paidPlanLive = workspace.planTier !== 'FREE' && Boolean(workspace.billingSubscriptionId) && workspace.subscriptionStatus === 'ACTIVE';
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get('paid') !== '1') return;
    const status = url.searchParams.get('status');
    for (const key of ['paid', 'status', 'request_id', 'checkout_id', 'order_id', 'customer_id', 'subscription_id', 'product_id', 'signature']) url.searchParams.delete(key);
    window.history.replaceState(null, '', url);
    if (status && !['active', 'succeeded', 'processing'].includes(status)) {
      setReturned('declined');
      return;
    }
    setReturned('confirming');
    onPaid?.();
    const timers = [2000, 5000, 9000, 15000, 25000, 40000].map((delay) =>
      window.setTimeout(() => void onWorkspaceUpdated().then(loadBilling), delay));
    const slow = window.setTimeout(() => setReturned((current) => (current === 'confirming' ? 'slow' : current)), 45000);
    return () => { timers.forEach((t) => window.clearTimeout(t)); window.clearTimeout(slow); };
    // Only on arrival from the checkout.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** The video a limit stopped, for one press back to it. */
  const video = returned ? rememberedVideo() : null;
  const confirmed = returned !== null && returned !== 'declined' && paidPlanLive;

  async function initiateCheckout(planId: PlanDef['id'], billing: BillingInterval = 'month') {
    setBusy(true);
    const result = await startCheckout(token, planId, billing);
    if (result.kind === 'leaving') return;
    setBusy(false);
    if (result.kind === 'changing') {
      onNotify(result.message);
      refreshAfterPayment();
      return;
    }
    if (result.kind === 'same') setPortalHint(result.message);
    onError(result.message);
  }

  /** A paying workspace changes plan on the subscription it has, which settles money at once: say so and ask first. */
  const subscribed = Boolean(workspace.billingSubscriptionId) && workspace.subscriptionStatus !== 'CANCELLED';
  async function choosePlan(plan: PlanDef, billing: BillingInterval, isUpgrade: boolean) {
    if (subscribed && plan.id !== 'FREE' && !await confirm({
      title: `Change to ${plan.name}?`,
      description: `The price difference for the rest of this period is ${isUpgrade ? 'charged' : 'settled'} now.`,
      confirmLabel: `Change to ${plan.name}`,
    })) return;
    await initiateCheckout(plan.id, billing);
  }

  // Pricing buttons and upgrade links send people here with ?checkout=pro (older links: ?upgrade=PRO):
  // that checkout opens once, as soon as the plans are known. Someone on Free with no finished clip yet sees the plans
  // instead: they have nothing to judge the price by, and a plan's own button still opens its checkout. Someone who pays
  // already is asked first, because a change is charged at once. `again` comes with the email about an unfinished
  // checkout: that person has chosen already.
  const checkoutStarted = useRef(false);
  useEffect(() => {
    if (checkoutStarted.current || !plans.length || (workspace.planTier === 'FREE' && finishedClip === undefined)) return;
    const url = new URL(window.location.href);
    const wanted = parsePlanParam(url.searchParams.get('checkout') ?? url.searchParams.get('upgrade'));
    if (!url.searchParams.has('checkout') && !url.searchParams.has('upgrade')) return;
    checkoutStarted.current = true;
    const again = url.searchParams.has('again');
    url.searchParams.delete('again');
    url.searchParams.delete('checkout');
    url.searchParams.delete('upgrade');
    window.history.replaceState(null, '', url);
    if (!wanted || !plans.some((plan) => plan.id === wanted) || wanted === workspace.planTier || workspace.limitsRestricted) return;
    if (subscribed) { openPlans({ plan: wanted }); return; }
    if (workspace.planTier === 'FREE' && finishedClip === false && !again) setClipFirst(true);
    else void initiateCheckout(wanted);
    // Runs when the plans and the clip fact arrive; the ref keeps it to one checkout.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plans.length, finishedClip]);

  useEffect(() => {
    if (clipFirst) document.getElementById('plans')?.scrollIntoView({ block: 'start' });
  }, [clipFirst]);

  async function openBillingPortal() {
    setBusy(true);
    const res = await apiRequest<{ portalUrl: string }>('/api/v1/billing/portal', {
      method: 'POST',
      token,
    });
    if (res.ok && res.json.data?.portalUrl) {
      window.location.href = res.json.data.portalUrl;
      return;
    }
    setBusy(false);
    onError(typeof res.json.error === 'string' ? res.json.error : 'Could not open the billing portal. Try again.');
  }

  function openCancelDialog() {
    setCancelReason(null);
    setCancelNote('');
    setCancelOpen(true);
  }

  async function cancelSubscription() {
    setBusy(true);
    const note = cancelNote.trim();
    const res = await apiRequest<{ cancelAtPeriodEnd?: boolean; accessEndsAt?: string | null }>(
      '/api/v1/billing/cancel', {
        method: 'POST',
        token,
        body: { ...(cancelReason ? { reason: cancelReason } : {}), ...(note ? { note } : {}) },
      });
    setBusy(false);
    if (res.ok) {
      setCancelOpen(false);
      await onWorkspaceUpdated();
      const endsAt = res.json.data?.accessEndsAt ? new Date(res.json.data.accessEndsAt) : null;
      if (res.json.data?.cancelAtPeriodEnd) {
        onNotify(endsAt
          ? `Subscription cancelled. Active until ${endsAt.toLocaleDateString(undefined, { dateStyle: 'long' })}.`
          : 'Subscription cancelled. Active until the end of the paid period.');
      } else {
        onNotify("Subscription cancelled. You're now on the Free plan.");
      }
    } else {
      onError(typeof res.json.error === 'string' ? res.json.error : 'Could not cancel the subscription. Try again.');
    }
  }

  /** The cancel dialog's alternative for Pro and Enterprise: move down to Starter on the same subscription. */
  async function switchToStarterInstead() {
    setCancelOpen(false);
    await initiateCheckout('STARTER', currentInterval === 'year' && yearlyAvailable.STARTER ? 'year' : 'month');
  }

  const showIntervalToggle = Object.values(yearlyAvailable).some(Boolean);
  // Hidden toggle means monthly, whatever was picked before.
  const shownInterval: BillingInterval = showIntervalToggle ? billingInterval : 'month';
  const offerStarter = workspace.planTier === 'PRO' || workspace.planTier === 'ENTERPRISE';
  const starterPlan = plans.find((plan) => plan.id === 'STARTER');

  const pct = Math.min(
    100,
    Math.round((workspace.clipsUsedThisPeriod / Math.max(1, workspace.monthlyClipLimit)) * 100),
  );

  return (
    <PageStack>
      <Panel
        title="Current plan and usage"
        description={<>Status: <span className="font-semibold text-foreground">{humanize(workspace.subscriptionStatus)}</span></>}
        action={(
          <>
            <Badge>{humanize(workspace.planTier)} plan</Badge>
            {workspace.billingCustomerId && (
              <Button variant="outline" size="sm" onClick={openBillingPortal} disabled={busy}>
                Invoices and payment
              </Button>
            )}
            {workspace.planTier !== 'FREE' && (
              <Button variant="outline" size="sm" onClick={openCancelDialog} disabled={busy}>
                Cancel plan
              </Button>
            )}
          </>
        )}
        bodyClassName="space-y-2"
      >
        {workspace.limitsRestricted && (
          <p className="text-xs text-muted-foreground">
            Your payment is overdue, so your workspace is on Free limits until it is paid.
          </p>
        )}
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">Clips this month</span>
          <span className="tabular-nums font-medium">
            {workspace.clipsUsedThisPeriod} / {workspace.monthlyClipLimit} clips ({pct}%)
          </span>
        </div>
        <div className="h-2.5 w-full overflow-hidden rounded-full bg-secondary">
          <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
        </div>
      </Panel>

      {returned && (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-card px-4 py-3 text-sm"
        >
          {confirmed ? (
            <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden />
          ) : returned === 'confirming' ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden />
          ) : (
            <TriangleAlert className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          )}
          <span className="font-mono text-xs text-muted-foreground">
            {confirmed ? 'Payment confirmed' : returned === 'declined' ? 'Not paid' : 'Payment received'}
          </span>
          <span className="order-last w-full min-w-0 sm:order-none sm:w-auto sm:flex-1">
            {confirmed
              ? `Your ${humanize(workspace.planTier)} plan is active.`
              : returned === 'confirming'
                ? 'Confirming with Creem. Your plan switches on in a few seconds.'
                : returned === 'slow'
                  ? 'This is taking longer than usual. Your plan switches on once the payment is confirmed.'
                  : 'The payment did not go through. Nothing was charged. Pick a plan below to try again.'}
          </span>
          {returned === 'slow' && !confirmed && (
            <Button size="sm" variant="outline" onClick={() => void onWorkspaceUpdated().then(loadBilling)}>
              Check again
            </Button>
          )}
          {confirmed && video && (
            <Button size="sm" asChild><Link href={video} onClick={forgetVideo}>Clip your video</Link></Button>
          )}
          <Button size="sm" variant="ghost" className="ml-auto sm:ml-0" onClick={() => setReturned(null)}>
            Dismiss
          </Button>
        </div>
      )}

      {portalHint && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm">
          <span>{portalHint}</span>
          <Button size="sm" variant="outline" onClick={openBillingPortal} disabled={busy}>
            Manage billing
          </Button>
        </div>
      )}

      <Section
        id="period-value"
        title="What you got this period"
        description={usage ? `Since ${new Date(usage.periodStart).toLocaleDateString(undefined, { dateStyle: 'medium' })}, when this billing period began.` : undefined}
      >
        {usage === undefined ? (
          <SkeletonRegion label="Loading this period's numbers">
            <SkeletonTiles count={3} />
          </SkeletonRegion>
        ) : usage === null ? (
          <p className="text-xs text-muted-foreground">Could not load usage. Reload the page to try again.</p>
        ) : usage.clipsMade === 0 && usage.clipsPosted === 0 ? (
          <p className="text-xs text-muted-foreground">No clips yet this month.</p>
        ) : (
          <StatStrip
            stats={[
              { label: 'Clips made', value: formatCount(usage.clipsMade) },
              { label: 'Clips posted', value: formatCount(usage.clipsPosted) },
              {
                label: 'Views',
                value: usage.views === null ? '–' : formatCount(usage.views),
                sub: usage.views === null ? 'Not measured yet' : 'Latest count on posted clips',
              },
            ]}
          />
        )}
      </Section>

      <Section
        id="plans"
        title="Plans"
        count={plans.length}
        action={showIntervalToggle ? (
          <Segmented label="Billing interval" value={billingInterval} options={INTERVAL_OPTIONS} onChange={setBillingInterval} />
        ) : undefined}
      >
      {clipFirst && (
        <Alert className="mb-4" action={<Button size="sm" variant="outline" asChild><Link href="/clips/new">Make a clip</Link></Button>}>
          <AlertTitle>See a clip first</AlertTitle>
          <AlertDescription>You have no finished clip yet. Free makes {workspace.monthlyClipLimit} a month, so you can check the quality before you pay.</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        {plans.map((p) => {
          // A paid tier is shown yearly only when the toggle says so and that tier can be bought yearly.
          const planInterval: BillingInterval = shownInterval === 'year' && p.id !== 'FREE' && yearlyAvailable[p.id] ? 'year' : 'month';
          const isCurrentTier = workspace.planTier === p.id;
          // On a paid tier, the same tier billed the other way is a change, not the current plan.
          const isCurrent = isCurrentTier && (p.id === 'FREE' || currentInterval === null || currentInterval === planInterval);
          const switchesInterval = isCurrentTier && !isCurrent;
          // Only a step up gets the filled button; moving down is offered, never pushed.
          const currentPrice = plans.find((plan) => plan.id === workspace.planTier)?.priceMonthlyUsd ?? 0;
          const isUpgrade = p.priceMonthlyUsd > currentPrice;
          const yearlyOnly = shownInterval === 'year' && p.id !== 'FREE' && !yearlyAvailable[p.id];
          return (
            <Card
              key={p.id}
              className={
                isCurrent
                  ? 'border-primary bg-card ring-1 ring-primary/40'
                  : 'border-border/70 bg-card/70'
              }
            >
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle className="font-display text-base">{p.name}</CardTitle>
                  {isCurrent && <Badge variant="live">Current</Badge>}
                </div>
                <div className="pt-1">
                  {planInterval === 'year' ? (
                    <>
                      <span className="font-display text-2xl font-bold tabular-nums">${formatCount(yearlyPriceUsd(p))}</span>
                      <span className="text-xs text-muted-foreground">/yr</span>
                      <p className="mt-0.5 font-mono text-xs text-muted-foreground">2 months free</p>
                    </>
                  ) : (
                    <>
                      <span className="font-display text-2xl font-bold tabular-nums">${p.priceMonthlyUsd}</span>
                      <span className="text-xs text-muted-foreground">/mo</span>
                      {yearlyOnly && <p className="mt-0.5 font-mono text-xs text-muted-foreground">Monthly only</p>}
                    </>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <ul className="space-y-1.5 text-xs text-muted-foreground">
                  {[`${p.monthlyClipLimit.toLocaleString('en-US')} clips a month`, streamHoursLabel(p.id), ...p.features].map((f) => (
                    <li key={f} className="flex items-start gap-1.5">
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
                <Button
                  className="w-full"
                  size="sm"
                  variant={isCurrent ? 'secondary' : isUpgrade ? 'default' : 'outline'}
                  disabled={isCurrent || busy}
                  onClick={() => void choosePlan(p, planInterval, isUpgrade)}
                >
                  {isCurrent
                    ? 'Current plan'
                    : switchesInterval
                      ? `Switch to ${planInterval === 'year' ? 'yearly' : 'monthly'} billing`
                      : isUpgrade ? `Upgrade to ${p.name}` : `Switch to ${p.name}`}
                </Button>
              </CardContent>
            </Card>
          );
        })}
      </div>
      </Section>

      <Panel title="Invoice history" count={invoices.length} bodyClassName={invoices.length === 0 ? 'p-5' : 'p-0'}>
        {invoices.length === 0 ? (
          <p className="text-xs text-muted-foreground">No invoices yet.</p>
        ) : (
          <div className="divide-y divide-border">
            {invoices.map((inv) => (
              <div
                key={inv.id}
                className="flex items-center justify-between px-5 py-2.5 text-xs"
              >
                <div>
                  <span className="font-semibold">{humanize(inv.planTier)}</span>
                  <span className="ml-2 text-muted-foreground">{new Date(inv.createdAt).toLocaleDateString()}</span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-mono">${(inv.amountCents / 100).toFixed(2)} {inv.currency}</span>
                  <StatusBadge status={inv.status} />
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>
      {confirmDialog}
      <Dialog
        open={cancelOpen}
        onClose={() => { if (!busy) setCancelOpen(false); }}
        title="Cancel subscription?"
        description="Your plan stays active until the end of the paid period, then moves to Free."
        footer={(
          <>
            <Button variant="ghost" size="sm" onClick={() => setCancelOpen(false)} disabled={busy}>Keep plan</Button>
            {offerStarter && (
              <Button variant="outline" size="sm" onClick={() => void switchToStarterInstead()} disabled={busy}>
                Switch to Starter instead
              </Button>
            )}
            <Button variant="destructive" size="sm" onClick={() => void cancelSubscription()} disabled={busy}>
              {busy ? 'Cancelling…' : 'Cancel subscription'}
            </Button>
          </>
        )}
      >
        <div className="space-y-4">
          <fieldset className="space-y-1.5">
            <legend className="mb-2 text-sm font-medium">Why are you cancelling? <span className="font-normal text-muted-foreground">(optional)</span></legend>
            {CANCEL_REASONS.map((option) => (
              <label key={option.value} className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm ${cancelReason === option.value ? 'border-primary bg-primary/5' : 'border-border'}`}>
                <input
                  type="radio"
                  name="cancel-reason"
                  value={option.value}
                  checked={cancelReason === option.value}
                  onChange={() => setCancelReason(option.value)}
                />
                {option.label}
              </label>
            ))}
          </fieldset>
          <div className="space-y-1">
            <Label htmlFor="cancel-note">Anything we should know? <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Textarea id="cancel-note" rows={3} maxLength={500} value={cancelNote} onChange={(e) => setCancelNote(e.target.value)} />
            <p className="text-right font-mono text-xs text-muted-foreground tabular-nums">{cancelNote.length}/500</p>
          </div>
          {offerStarter && (
            <p className="text-xs text-muted-foreground">
              {starterPlan
                ? `Starter includes ${formatCount(starterPlan.monthlyClipLimit)} clips a month for $${starterPlan.priceMonthlyUsd} a month. The price difference is settled pro rata.`
                : 'Starter costs less and keeps your workspace on a paid plan.'}
            </p>
          )}
        </div>
      </Dialog>
    </PageStack>
  );
}

const PRIORITY_LABELS = { LOW: 'Low', NORMAL: 'Normal', HIGH: 'Urgent' } as const;

export function SupportAndDocsView({
  token,
  onNotify,
  onError,
}: {
  token: string;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [tickets, setTickets] = useState<SupportTicketItem[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [priority, setPriority] = useState<'LOW' | 'NORMAL' | 'HIGH'>('NORMAL');
  const [sending, setSending] = useState(false);

  const loadTickets = useCallback(async () => {
    const res = await apiRequest<SupportTicketItem[]>('/api/v1/support/tickets', { token });
    if (res.ok && res.json.data) setTickets(res.json.data);
    setLoadState(res.ok && res.json.data ? 'ready' : 'error');
  }, [token]);

  useEffect(() => {
    void loadTickets();
  }, [loadTickets]);

  async function submitTicket(e: React.FormEvent) {
    e.preventDefault();
    if (sending) return;
    setSending(true);
    const res = await apiRequest('/api/v1/support/tickets', {
      method: 'POST',
      token,
      body: { subject, message, priority },
    });
    if (res.ok) {
      setSubject('');
      setMessage('');
      await loadTickets();
      onNotify('Message sent.');
    } else {
      onError(typeof res.json.error === 'string' ? res.json.error : 'Could not send your message. Try again.');
    }
    setSending(false);
  }

  return (
    <PageStack className="max-w-2xl">
      <Panel title="Contact support">
        <form onSubmit={submitTicket} className="space-y-3">
          <Input
            required
            aria-label="Subject"
            placeholder="Subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
          />
          <Textarea
            required
            minLength={10}
            rows={3}
            aria-label="Message"
            placeholder="Your question or issue"
            value={message}
            onChange={(e) => setMessage(e.target.value)} />
          <div className="flex items-center justify-between">
            <div className="flex gap-1.5">
              {(['LOW', 'NORMAL', 'HIGH'] as const).map((p) => (
                <Button
                  key={p}
                  type="button"
                  size="sm"
                  variant={priority === p ? 'selected' : 'outline'}
                  onClick={() => setPriority(p)}
                >
                  {PRIORITY_LABELS[p]}
                </Button>
              ))}
            </div>
            <Button type="submit" size="sm" disabled={sending}>
              {sending ? 'Sending…' : 'Send message'}
            </Button>
          </div>
        </form>
      </Panel>

      {/* Past messages; nothing to show until the first one is sent. */}
      {(loadState !== 'ready' || tickets.length > 0) && (
        <Panel title="Your messages" count={loadState === 'ready' ? tickets.length : undefined} bodyClassName="p-0">
          {loadState === 'error' && (
            <div role="alert" className="flex items-center gap-3 px-5 py-3 text-sm">
              <span>Could not load your past messages.</span>
              <Button size="sm" variant="outline" onClick={() => void loadTickets()}>Try again</Button>
            </div>
          )}
          {loadState === 'loading' && (
            <p role="status" className="px-5 py-3 text-xs text-muted-foreground">Loading your messages…</p>
          )}
          {tickets.length > 0 && (
            <div className="divide-y divide-border border-border [&:not(:first-child)]:border-t">
              {tickets.map((t) => (
                <div key={t.id} className="space-y-1 px-5 py-3 text-xs">
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="font-semibold">{t.subject}</h3>
                    <StatusBadge status={t.status} />
                  </div>
                  <p className="text-muted-foreground">{t.message}</p>
                </div>
              ))}
            </div>
          )}
        </Panel>
      )}
    </PageStack>
  );
}
