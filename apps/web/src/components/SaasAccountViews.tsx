'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  CreditCard,
  KeyRound,
  LifeBuoy,
  ShieldAlert,
  Trash2,
  UserCog,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  apiRequest,
  type ApiKeyItem,
  type InvoiceItem,
  type PlanDef,
  type SaasUser,
  type SaasWorkspace,
  type SupportTicketItem,
} from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { loadPaddle, openPaddleCheckout, type PaddleClient } from '@/lib/paddle';

interface BillingViewProps {
  token: string;
  workspace: SaasWorkspace;
  plans: PlanDef[];
  onWorkspaceUpdated: () => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}

export function BillingView({
  token,
  workspace,
  plans,
  onWorkspaceUpdated,
  onNotify,
  onError,
}: BillingViewProps) {
  const [invoices, setInvoices] = useState<InvoiceItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [portalHint, setPortalHint] = useState<string | null>(null);
  const [paddleClient, setPaddleClient] = useState<PaddleClient | null>(null);

  const loadBilling = useCallback(async () => {
    const res = await apiRequest<{ invoices: InvoiceItem[]; paddle: PaddleClient | null }>('/api/v1/billing/subscription', {
      token,
    });
    if (res.ok && res.json.data) {
      setInvoices(res.json.data.invoices);
      setPaddleClient(res.json.data.paddle ?? null);
    }
  }, [token]);

  useEffect(() => {
    void loadBilling();
  }, [loadBilling]);

  // The plan can change elsewhere (admin override, Paddle webhook), so reload it when Billing opens.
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

  // Paddle's own links (for example "update payment method" emails) open this page with ?_ptxn=…;
  // Paddle.js opens that checkout by itself once it is initialized.
  useEffect(() => {
    if (!paddleClient || !new URL(window.location.href).searchParams.get('_ptxn')) return;
    void loadPaddle(paddleClient).catch(() => onError('Could not load the payment form. Check your connection and reload.'));
  }, [paddleClient, onError]);

  const checkoutEvent = useCallback((name: string) => {
    if (name === 'checkout.completed') {
      onNotify('Payment received. Your plan updates as soon as Paddle confirms it.');
      refreshAfterPayment();
    }
    if (name === 'checkout.closed') setBusy(false);
  }, [onNotify, refreshAfterPayment]);

  async function initiateCheckout(planId: PlanDef['id']) {
    setBusy(true);
    try {
      const res = await apiRequest<{ transactionId?: string; paddle?: PaddleClient; planChange?: boolean; message?: string }>('/api/v1/billing/checkout', {
        method: 'POST',
        token,
        body: { planTier: planId },
      });
      if (res.ok && res.json.data?.transactionId && res.json.data.paddle) {
        await openPaddleCheckout(res.json.data.paddle, res.json.data.transactionId, checkoutEvent);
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
      if (res.json.errorCode === 'EMAIL_NOT_VERIFIED') {
        onError(typeof res.json.error === 'string'
          ? res.json.error
          : 'Verify your email address before upgrading.');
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

  // The pricing page sends people here with ?upgrade=PLAN: start that checkout once.
  useEffect(() => {
    const url = new URL(window.location.href);
    const wanted = url.searchParams.get('upgrade');
    if (!wanted) return;
    url.searchParams.delete('upgrade');
    window.history.replaceState(null, '', url);
    if (plans.some((plan) => plan.id === wanted) && wanted !== workspace.planTier) void initiateCheckout(wanted as PlanDef['id']);
    // Only on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    if (!window.confirm('Cancel your subscription? Your plan stays active until the end of the period you paid for, then the workspace moves to the Free plan.')) return;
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
        <CardHeader className="flex flex-row items-center justify-between">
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
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">Monthly clip quota</span>
            <span className="tabular-nums font-medium">
              {workspace.clipsUsedThisPeriod} / {workspace.monthlyClipLimit} clips ({pct}%)
            </span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-secondary">
            <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
          </div>
        </CardContent>
      </Card>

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
                  variant={isCurrent ? 'secondary' : 'default'}
                  disabled={isCurrent || busy}
                  onClick={() => initiateCheckout(p.id)}
                >
                  {isCurrent ? 'Current plan' : `Switch to ${p.name}`}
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
                    <Badge variant={inv.status === 'PAID' ? 'default' : 'destructive'}>{humanize(inv.status)}</Badge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

interface SettingsAndKeysViewProps {
  token: string;
  user: SaasUser;
  workspace: SaasWorkspace;
  onUpdated: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export function SettingsAndKeysView({
  token,
  user,
  workspace,
  onUpdated,
  onNotify,
}: SettingsAndKeysViewProps) {
  const [name, setName] = useState(user.name);
  const [wsName, setWsName] = useState(workspace.name);
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');

  const [keys, setKeys] = useState<ApiKeyItem[]>([]);
  const [keyName, setKeyName] = useState('');
  const [newlyCreatedKey, setNewlyCreatedKey] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<'profile' | 'password' | 'key' | null>(null);

  const loadKeys = useCallback(async () => {
    const res = await apiRequest<ApiKeyItem[]>('/api/v1/api-keys', { token });
    if (res.ok && res.json.data) setKeys(res.json.data);
  }, [token]);

  useEffect(() => {
    void loadKeys();
  }, [loadKeys]);

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (busyAction) return;
    setBusyAction('profile');
    const res = await apiRequest('/api/v1/account/profile', {
      method: 'PATCH',
      token,
      body: { name, workspaceName: wsName },
    });
    if (res.ok) {
      await onUpdated();
      onNotify('Profile and workspace updated.');
    } else {
      onNotify(typeof res.json.error === 'string' ? res.json.error : 'Could not save your changes. Try again.');
    }
    setBusyAction(null);
  }

  async function changePassword(e: React.FormEvent) {
    e.preventDefault();
    if (busyAction) return;
    setBusyAction('password');
    const res = await apiRequest('/api/v1/auth/change-password', {
      method: 'POST',
      token,
      body: { currentPassword: curPw, newPassword: newPw },
    });
    if (res.ok) {
      setCurPw('');
      setNewPw('');
      onNotify('Password updated securely.');
    } else {
      onNotify(typeof res.json.error === 'string' ? res.json.error : 'Password change failed.');
    }
    setBusyAction(null);
  }

  async function createKey(e: React.FormEvent) {
    e.preventDefault();
    if (!keyName.trim() || busyAction) return;
    setBusyAction('key');
    const res = await apiRequest<{ rawKey: string }>('/api/v1/api-keys', {
      method: 'POST',
      token,
      body: { name: keyName.trim() },
    });
    if (res.ok && res.json.data) {
      setNewlyCreatedKey(res.json.data.rawKey);
      setKeyName('');
      await loadKeys();
      onNotify('API key generated. Copy it now — it will not be shown again.');
    } else {
      onNotify(typeof res.json.error === 'string' ? res.json.error : 'Could not create API key.');
    }
    setBusyAction(null);
  }

  async function revokeKey(id: string) {
    const res = await apiRequest(`/api/v1/api-keys/${id}/revoke`, { method: 'POST', token });
    if (res.ok) {
      await loadKeys();
      onNotify('API key revoked.');
    } else {
      onNotify(typeof res.json.error === 'string' ? res.json.error : 'Could not revoke the key. Try again.');
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card className="border-border/70 bg-card/80">
        <CardHeader>
          <CardTitle className="font-display text-base flex items-center gap-2">
            <UserCog className="h-4 w-4 text-primary" /> Profile &amp; Workspace
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={saveProfile} className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="account-full-name">Full Name</Label>
              <Input id="account-full-name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="account-workspace-name">Workspace Name</Label>
              <Input id="account-workspace-name" value={wsName} onChange={(e) => setWsName(e.target.value)} />
            </div>
            <Button type="submit" size="sm" disabled={busyAction !== null}>
              {busyAction === 'profile' ? 'Saving…' : 'Save Changes'}
            </Button>
          </form>

          <hr className="my-5 border-border/60" />

          <form onSubmit={changePassword} className="space-y-3">
            <div className="text-sm font-medium">Change Password</div>
            <Input
              type="password"
              aria-label="Current password"
              placeholder="Current password"
              value={curPw}
              onChange={(e) => setCurPw(e.target.value)}
            />
            <Input
              type="password"
              aria-label="New password"
              placeholder="New password (8+ chars, letter + number)"
              value={newPw}
              onChange={(e) => setNewPw(e.target.value)}
            />
            <Button type="submit" variant="outline" size="sm" disabled={busyAction !== null}>
              {busyAction === 'password' ? 'Updating…' : 'Update Password'}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card className="border-border/70 bg-card/80">
        <CardHeader>
          <CardTitle className="font-display text-base flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-primary" /> Workspace API Keys
          </CardTitle>
          <CardDescription>
            Use API keys to connect your own tools.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={createKey} className="flex gap-2">
            <Input
              aria-label="API key name"
              placeholder="e.g. My clip tool"
              value={keyName}
              onChange={(e) => setKeyName(e.target.value)}
            />
            <Button type="submit" size="sm" disabled={busyAction !== null}>
              {busyAction === 'key' ? 'Generating…' : 'Generate'}
            </Button>
          </form>

          {newlyCreatedKey && (
            <div className="rounded-lg border border-primary/50 bg-primary/10 p-3 space-y-2">
              <div className="text-xs font-semibold">Copy your new API key (shown once):</div>
              <div className="flex items-center gap-2">
                <code className="flex-1 truncate rounded bg-background/80 px-2 py-1 font-mono text-xs">
                  {newlyCreatedKey}
                </code>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard.writeText(newlyCreatedKey);
                    onNotify('Copied API key to clipboard.');
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            {keys.map((k) => (
              <div
                key={k.id}
                className="flex items-center justify-between rounded-lg border border-border/60 px-3 py-2 text-xs"
              >
                <div>
                  <div className="font-medium">{k.name}</div>
                  <div className="font-mono text-muted-foreground">{k.keyPrefix}••••••••</div>
                </div>
                {k.revokedAt ? (
                  <Badge variant="outline">Revoked</Badge>
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => revokeKey(k.id)}>
                    <Trash2 className="h-3.5 w-3.5 text-destructive" />
                  </Button>
                )}
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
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
                  <Badge variant="outline">{humanize(t.status)}</Badge>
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

export function SuperAdminView({
  token,
  onNotify,
}: {
  token: string;
  onNotify: (msg: string) => void;
}) {
  const [data, setData] = useState<{
    totals: { users: number; workspaces: number; clipsExecuted: number; totalRevenueUsd: number; openTickets: number };
    users: Array<{ id: string; email: string; name: string; systemRole: string; status: string }>;
    workspaces: Array<{ id: string; name: string; planTier: string; clipsUsedThisPeriod: number; monthlyClipLimit: number }>;
  } | null>(null);

  const loadOverview = useCallback(async () => {
    const res = await apiRequest<typeof data>('/api/v1/admin/overview', { token });
    if (res.ok && res.json.data) setData(res.json.data);
  }, [token]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  async function toggleUserStatus(userId: string, currentStatus: string) {
    const nextStatus = currentStatus === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    const res = await apiRequest(`/api/v1/admin/users/${userId}/status`, {
      method: 'PATCH',
      token,
      body: { status: nextStatus },
    });
    if (res.ok) {
      await loadOverview();
      onNotify(`User status updated to ${nextStatus}.`);
    }
  }

  if (!data) {
    return <p className="text-sm text-muted-foreground">Loading platform overview...</p>;
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {[
          { label: 'Total Users', value: data.totals.users },
          { label: 'Workspaces', value: data.totals.workspaces },
          { label: 'Clips Executed', value: data.totals.clipsExecuted },
          { label: 'Revenue (USD)', value: `$${data.totals.totalRevenueUsd}` },
          { label: 'Open Tickets', value: data.totals.openTickets },
        ].map((kpi) => (
          <Card key={kpi.label} className="border-border/70 bg-card/80">
            <CardContent className="pt-5">
              <div className="text-xs text-muted-foreground">{kpi.label}</div>
              <div className="font-display text-2xl font-bold mt-1">{kpi.value}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card className="border-border/70 bg-card/80">
        <CardHeader>
          <CardTitle className="font-display text-base flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-primary" /> Platform Users &amp; Account Governance
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {data.users.map((u) => (
            <div
              key={u.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 px-3 py-2 text-xs"
            >
              <div>
                <span className="font-semibold">{u.name}</span>
                <span className="ml-2 text-muted-foreground">{u.email}</span>
                <Badge variant="outline" className="ml-2">{u.systemRole}</Badge>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant={u.status === 'ACTIVE' ? 'default' : 'destructive'}>{u.status}</Badge>
                {u.systemRole !== 'SUPER_ADMIN' && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => toggleUserStatus(u.id, u.status)}
                  >
                    {u.status === 'ACTIVE' ? 'Suspend' : 'Reactivate'}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
