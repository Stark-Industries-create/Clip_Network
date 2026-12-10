'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  CreditCard,
  LifeBuoy,
  Loader2,
  TriangleAlert,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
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
import { parsePlanParam } from '@/lib/upgrade';
import { useConfirm } from '@/components/ui/dialog';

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
  const { confirm: askConfirm, dialog: confirmDialog } = useConfirm();
  const [invoices, setInvoices] = useState<InvoiceItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [portalHint, setPortalHint] = useState<string | null>(null);
  /** Back from Dodo's checkout: waiting for the payment to be confirmed, confirmed, slow, or not paid. */
  const [returned, setReturned] = useState<'confirming' | 'slow' | 'declined' | null>(null);

  const loadBilling = useCallback(async () => {
    const res = await apiRequest<{ invoices: InvoiceItem[] }>('/api/v1/billing/subscription', {
      token,
    });
    if (res.ok && res.json.data) {
      setInvoices(res.json.data.invoices);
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

  // Dodo's checkout sends the customer back here with ?paid=1 (and its own subscription_id and status).
  // The plan changes when Dodo's webhook lands, usually within seconds: show that, and check until it has.
  const paidPlanLive = workspace.planTier !== 'FREE' && Boolean(workspace.billingSubscriptionId) && workspace.subscriptionStatus === 'ACTIVE';
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get('paid') !== '1') return;
    const status = url.searchParams.get('status');
    for (const key of ['paid', 'status', 'subscription_id', 'payment_id', 'email']) url.searchParams.delete(key);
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
  const confirmed = returned !== null && returned !== 'declined' && paidPlanLive;

  async function initiateCheckout(planId: PlanDef['id']) {
    setBusy(true);
    try {
      const res = await apiRequest<{ checkoutUrl?: string; planChange?: boolean; message?: string }>('/api/v1/billing/checkout', {
        method: 'POST',
        token,
        body: { planTier: planId },
      });
      if (res.ok && res.json.data?.checkoutUrl) {
        // Dodo's secure checkout page; it sends the customer back to this page when they are done.
        window.location.assign(res.json.data.checkoutUrl);
        return;
      }
      if (res.ok && res.json.data?.planChange) {
        onNotify(res.json.data.message ?? 'Changing your plan.');
        refreshAfterPayment();
        setBusy(false);
        return;
      }
      if (res.status === 409) {
        const msg = typeof res.json.error === 'string'
          ? res.json.error
          : 'You already have this plan.';
        setPortalHint(msg);
        onError(msg);
        setBusy(false);
        return;
      }
      onError(typeof res.json.error === 'string' && res.ok === false
        ? res.json.error
        : 'Plan changes are not available yet. Contact support and we will help you upgrade.');
    } catch {
      onError('Could not reach billing. Try again.');
    }
    setBusy(false);
  }

  // Pricing buttons and upgrade links send people here with ?checkout=pro (older links: ?upgrade=PRO):
  // that checkout opens once, as soon as the plans are known.
  const checkoutStarted = useRef(false);
  useEffect(() => {
    if (checkoutStarted.current || !plans.length) return;
    const url = new URL(window.location.href);
    const wanted = parsePlanParam(url.searchParams.get('checkout') ?? url.searchParams.get('upgrade'));
    if (!url.searchParams.has('checkout') && !url.searchParams.has('upgrade')) return;
    checkoutStarted.current = true;
    url.searchParams.delete('checkout');
    url.searchParams.delete('upgrade');
    window.history.replaceState(null, '', url);
    if (wanted && plans.some((plan) => plan.id === wanted) && wanted !== workspace.planTier) void initiateCheckout(wanted);
    // Runs when the plans arrive; the ref keeps it to one checkout.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plans.length]);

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
    onError(typeof res.json.error === 'string' ? res.json.error : 'Could not open the billing portal.');
  }

  async function cancelSubscription() {
    if (!(await askConfirm({ title: 'Cancel your subscription?', description: 'Your plan stays active until the end of the period you paid for, then the workspace moves to the Free plan.', confirmLabel: 'Cancel subscription', cancelLabel: 'Keep my plan', destructive: true }))) return;
    setBusy(true);
    const res = await apiRequest<{ cancelAtPeriodEnd?: boolean; accessEndsAt?: string | null }>(
      '/api/v1/billing/cancel', { method: 'POST', token });
    setBusy(false);
    if (res.ok) {
      await onWorkspaceUpdated();
      const endsAt = res.json.data?.accessEndsAt ? new Date(res.json.data.accessEndsAt) : null;
      if (res.json.data?.cancelAtPeriodEnd) {
        onNotify(endsAt
          ? `Subscription cancelled. Your plan stays active until ${endsAt.toLocaleDateString(undefined, { dateStyle: 'long' })}.`
          : 'Subscription cancelled. Your plan stays active until the end of the period you paid for.');
      } else {
        onNotify("Subscription cancelled. You're now on the Free plan.");
      }
    } else {
      onError(typeof res.json.error === 'string' ? res.json.error : 'Could not cancel the subscription.');
    }
  }

  const pct = Math.min(
    100,
    Math.round((workspace.clipsUsedThisPeriod / Math.max(1, workspace.monthlyClipLimit)) * 100),
  );

  return (
    <div className="space-y-6">
      <Card className="border-border/70 bg-card/85">
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="font-display text-lg flex items-center gap-2">
              <CreditCard className="h-4 w-4 text-primary" /> Current plan and usage
            </CardTitle>
            <CardDescription>
              Status: <span className="font-semibold">{humanize(workspace.subscriptionStatus)}</span>
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Badge>{humanize(workspace.planTier)} plan</Badge>
            {workspace.billingCustomerId && (
              <Button variant="outline" size="sm" onClick={openBillingPortal} disabled={busy}>
                Invoices and payment
              </Button>
            )}
            {workspace.planTier !== 'FREE' && (
              <Button variant="outline" size="sm" onClick={cancelSubscription} disabled={busy}>
                Cancel plan
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-2">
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
        </CardContent>
      </Card>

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
          <span className="font-mono text-[11px] uppercase tracking-wide text-muted-foreground">
            {confirmed ? 'Payment confirmed' : returned === 'declined' ? 'Not paid' : 'Payment received'}
          </span>
          <span className="order-last w-full min-w-0 sm:order-none sm:w-auto sm:flex-1">
            {confirmed
              ? `Your ${humanize(workspace.planTier)} plan is active.`
              : returned === 'confirming'
                ? 'Confirming with Dodo Payments. Your plan switches on in a few seconds.'
                : returned === 'slow'
                  ? 'This is taking longer than usual. Your payment is safe; the plan switches on as soon as it is confirmed.'
                  : 'The payment did not go through, so nothing was charged. Pick a plan below to try again.'}
          </span>
          {returned === 'slow' && !confirmed && (
            <Button size="sm" variant="outline" onClick={() => void onWorkspaceUpdated().then(loadBilling)}>
              Check again
            </Button>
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

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        {plans.map((p) => {
          const isCurrent = workspace.planTier === p.id;
          // Only a step up gets the filled button; moving down is offered, never pushed.
          const currentPrice = plans.find((plan) => plan.id === workspace.planTier)?.priceMonthlyUsd ?? 0;
          const isUpgrade = p.priceMonthlyUsd > currentPrice;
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
                  {isCurrent && <Badge>Current</Badge>}
                </div>
                <div className="pt-1">
                  <span className="font-display text-2xl font-bold">${p.priceMonthlyUsd}</span>
                  <span className="text-xs text-muted-foreground">/mo</span>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <ul className="space-y-1.5 text-xs text-muted-foreground">
                  {p.features.map((f) => (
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
                  onClick={() => initiateCheckout(p.id)}
                >
                  {isCurrent ? 'Current plan' : isUpgrade ? `Upgrade to ${p.name}` : `Switch to ${p.name}`}
                </Button>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Card className="border-border/70 bg-card/80">
        <CardHeader>
          <CardTitle className="font-display text-base">Invoice history</CardTitle>
        </CardHeader>
        <CardContent>
          {invoices.length === 0 ? (
            <p className="text-xs text-muted-foreground">No invoices recorded yet.</p>
          ) : (
            <div className="space-y-2">
              {invoices.map((inv) => (
                <div
                  key={inv.id}
                  className="flex items-center justify-between rounded-lg border border-border/60 px-3 py-2 text-xs"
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
        </CardContent>
      </Card>
      {confirmDialog}
    </div>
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
      onNotify('Message sent. Our team will get back to you soon.');
    } else {
      onError(typeof res.json.error === 'string' ? res.json.error : 'Could not send your message. Try again.');
    }
    setSending(false);
  }

  return (
    <div className="max-w-2xl">
      <Card className="border-border/70 bg-card/80">
        <CardHeader>
          <CardTitle className="font-display text-base flex items-center gap-2">
            <LifeBuoy className="h-4 w-4 text-primary" /> Contact Support
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={submitTicket} className="space-y-3">
            <Input
              required
              aria-label="Subject"
              placeholder="Subject"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
            />
            <textarea
              required
              minLength={10}
              rows={3}
              aria-label="Message"
              placeholder="Describe your question or issue..."
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            />
            <div className="flex items-center justify-between">
              <div className="flex gap-1.5">
                {(['LOW', 'NORMAL', 'HIGH'] as const).map((p) => (
                  <Button
                    key={p}
                    type="button"
                    size="sm"
                    variant={priority === p ? 'default' : 'outline'}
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

          {loadState === 'error' && (
            <div role="alert" className="flex items-center gap-3 text-sm">
              <span>Could not load your past messages.</span>
              <Button size="sm" variant="outline" onClick={() => void loadTickets()}>Retry</Button>
            </div>
          )}
          {loadState === 'loading' && (
            <p role="status" className="text-xs text-muted-foreground">Loading your messages…</p>
          )}
          <div className="space-y-2 pt-2">
            {tickets.map((t) => (
              <div key={t.id} className="rounded-lg border border-border/60 p-3 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">{t.subject}</span>
                  <StatusBadge status={t.status} />
                </div>
                <p className="text-muted-foreground">{t.message}</p>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
