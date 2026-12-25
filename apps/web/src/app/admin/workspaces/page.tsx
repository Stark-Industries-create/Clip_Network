'use client';

import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Activity, Building2, CreditCard, Gauge, LifeBuoy, SearchX, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StatusBadge, statusTone, type StatusTone } from '@/components/ui/status-badge';
import { SplitBar, type Tone } from '@/components/ui/viz';
import {
  billingSourceLabel, invoiceLabel, planLabel, priorityLabel, subscriptionLabel, ticketStatusLabel, accountLabel, workspaceBillingLabel,
} from '@/components/admin/admin-labels';
import {
  AdminPage, DataBoundary, DataTable, DetailDrawer, DrawerSection, EmptyState, FactList, Frame, LoadingPanel, Pagination,
  RefreshControl, RowButton, SearchBox, Section, SelectFilter, Td, Th, Toolbar, queryString, useAdminData, useDebounced,
} from '@/components/admin/console/kit';
import { formatDate, formatDateTime, formatDuration, formatMoney, formatNumber, formatUsd, timeAgo } from '@/components/admin/console/format';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { friendlyError, humanize } from '@/lib/humanize';
import { cn } from '@/lib/utils';

// Shapes from apps/api/src/admin-console-routes.ts (GET /api/v1/admin/console/workspaces and /workspaces/:workspaceId).
interface WorkspaceRow {
  id: string;
  name: string;
  slug: string;
  planTier: string;
  subscriptionStatus: string;
  billingProviderMode: string;
  clipsUsed: number;
  clipLimit: number;
  owner: { id: string; name: string; email: string } | null;
  members: number;
  creators: number;
  clips: number;
  mrrUsd: number;
  given: boolean;
  createdAt: string;
  deletionScheduledAt: string | null;
}

interface WorkspacesPage {
  total: number;
  page: number;
  pageSize: number;
  items: WorkspaceRow[];
}

interface WorkspaceDetail {
  id: string;
  name: string;
  slug: string;
  planTier: string;
  subscriptionStatus: string;
  billingProviderMode: string;
  billingEventAt: string | null;
  clipsUsedThisPeriod: number;
  monthlyClipLimit: number;
  bonusClips: number;
  analysisSecondsUsed: number;
  periodResetAt: string | null;
  primaryPlatform: string | null;
  autoPublishEnabled: boolean;
  createdAt: string;
  deletionScheduledAt: string | null;
  hasBillingCustomer: boolean;
  hasBillingSubscription: boolean;
  mrrUsd: number;
  given: boolean;
  members: Array<{ id: string; name: string; email: string; status: string; role: string; joinedAt: string }>;
  invoices: Array<{ id: string; planTier: string; amountCents: number; currency: string; status: string; providerMode: string; createdAt: string }>;
  tickets: Array<{ id: string; subject: string; status: string; priority: string; createdAt: string }>;
  counts: { creators: number; socialAccounts: number; clips: number; publishPosts: number };
  clipStates: Record<string, number>;
  postStates: Record<string, number>;
  activity: Array<{ id: string; action: string; entityType: string; createdAt: string }>;
}

const PAGE_SIZE = 25;
const PLANS = ['FREE', 'STARTER', 'PRO', 'ENTERPRISE'] as const;
const BILLING_STATUSES = ['ACTIVE', 'PAST_DUE', 'CANCELLED'] as const;

const PLAN_OPTIONS = [{ value: '', label: 'Any plan' }, ...PLANS.map((p) => ({ value: p, label: planLabel(p) }))];
const STATUS_OPTIONS = [
  { value: '', label: 'Any' }, { value: 'ACTIVE', label: 'Paying' }, { value: 'GIVEN', label: 'Given, not charged' },
  { value: 'PAST_DUE', label: 'Payment overdue' }, { value: 'CANCELLED', label: 'Cancelled' },
];

const MEMBER_ROLE: Record<string, string> = { OWNER: 'Owner', ADMIN: 'Admin', EDITOR: 'Editor', OPERATOR: 'Reviewer', VIEWER: 'Viewer' };

/** Clips used against the monthly limit, with a slim bar. */
function UsageBar({ used, limit, wide = false }: { used: number; limit: number; wide?: boolean }) {
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const tone = pct >= 100 ? 'bg-destructive' : pct >= 80 ? 'bg-warning' : 'bg-foreground/60';
  return (
    <div className={cn('space-y-1', wide ? 'w-full' : 'w-28')}>
      <div className="font-mono text-xs tabular-nums">
        {formatNumber(used)} <span className="text-muted-foreground">of {formatNumber(limit)}</span>
      </div>
      <div
        role="meter"
        aria-label="Clips used this month"
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={Math.min(used, limit)}
        className="h-1 overflow-hidden rounded-full bg-secondary"
      >
        <div className={cn('h-full rounded-full', tone)} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

// useSearchParams needs a Suspense boundary so the page can still be prerendered.
export default function AdminWorkspacesPage() {
  return <Suspense fallback={null}><Workspaces /></Suspense>;
}

function Workspaces() {
  // A workspace named on Analytics links here with its name already in the search box.
  const params = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [plan, setPlan] = useState('');
  const [status, setStatus] = useState('');
  // Billing, People and Clip processing link straight to one workspace with ?open=.
  const [openId, setOpenId] = useState<string | null>(params.get('open'));
  const search = useDebounced(q.trim(), 300);

  // A new search or filter starts again from the first page.
  const filterKey = [search, plan, status].join('|');
  const [paging, setPaging] = useState({ key: filterKey, page: 1 });
  const page = paging.key === filterKey ? paging.page : 1;
  const setPage = (next: number) => setPaging({ key: filterKey, page: next });

  const list = useAdminData<WorkspacesPage>(
    `/api/v1/admin/console/workspaces${queryString({ q: search, plan, status, page, pageSize: PAGE_SIZE })}`,
  );
  const filtered = Boolean(search || plan || status);

  function clearFilters() {
    setQ(''); setPlan(''); setStatus('');
  }

  return (
    <AdminPage
      title="Workspaces"
      description="Every customer workspace: who owns it, how many clips it has used this month, its plan and its payment status."
      actions={<RefreshControl updatedAt={list.updatedAt} refreshing={list.refreshing} onRefresh={list.reload} />}
    >
      <Section title="Workspaces" count={list.data ? `${formatNumber(list.data.total)} in total` : undefined}>
      <Toolbar>
        <SearchBox value={q} onChange={setQ} placeholder="Workspace name or owner email…" label="Search workspaces" />
        <SelectFilter label="Plan" value={plan} options={PLAN_OPTIONS} onChange={setPlan} />
        <SelectFilter label="Billing" value={status} options={STATUS_OPTIONS} onChange={setStatus} />
      </Toolbar>

      <DataBoundary state={list} loading={<LoadingPanel label="Loading workspaces" rows={8} />}>
        {(data) => (
          <Frame>
            {data.items.length === 0 ? (
              filtered ? (
                <EmptyState
                  compact
                  className="m-4"
                  icon={SearchX}
                  title="No workspace matches"
                  description="Try another name or the owner's email, or clear the filters."
                  action={{ label: 'Clear filters', onClick: clearFilters }}
                />
              ) : (
                <EmptyState
                  compact
                  className="m-4"
                  icon={Building2}
                  title="No workspaces yet"
                  description="A workspace is created for every customer who signs up. Check the people list for new accounts."
                  action={{ label: 'Open people', href: '/admin/users' }}
                />
              )
            ) : (
              <>
                <DataTable label="Workspaces">
                  <thead>
                    <tr>
                      <Th>Workspace</Th>
                      <Th>Plan</Th>
                      <Th>Billing</Th>
                      <Th>Clips this month</Th>
                      <Th align="right">Members</Th>
                      <Th align="right">Monthly value</Th>
                      <Th>Created</Th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {data.items.map((w) => {
                      const billing = workspaceBillingLabel(w);
                      return (
                        <tr key={w.id} onClick={() => setOpenId(w.id)} className="cursor-pointer transition-colors hover:bg-secondary/40">
                          <Td>
                            <RowButton onOpen={() => setOpenId(w.id)} label={`Open details for ${w.name}`}>{w.name}</RowButton>
                            <div className="text-xs text-muted-foreground">{w.owner?.email ?? 'No owner'}</div>
                          </Td>
                          <Td className="whitespace-nowrap">{planLabel(w.planTier)}</Td>
                          <Td>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <StatusBadge tone={billing.tone} size="sm">{billing.label}</StatusBadge>
                              {w.deletionScheduledAt && <StatusBadge tone="warning" size="sm">Deleting</StatusBadge>}
                            </div>
                          </Td>
                          <Td><UsageBar used={w.clipsUsed} limit={w.clipLimit} /></Td>
                          <Td align="right" className="font-mono text-xs">{formatNumber(w.members)}</Td>
                          <Td align="right" className="font-mono text-xs">{formatUsd(w.mrrUsd)}</Td>
                          <Td className="whitespace-nowrap font-mono text-xs text-muted-foreground">{formatDate(w.createdAt)}</Td>
                        </tr>
                      );
                    })}
                  </tbody>
                </DataTable>
                <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
              </>
            )}
          </Frame>
        )}
      </DataBoundary>
      </Section>

      <WorkspaceDrawer id={openId} onClose={() => setOpenId(null)} onChanged={list.reload} />
    </AdminPage>
  );
}

const BAR_TONE: Record<StatusTone, Tone> = { success: 'success', danger: 'danger', warning: 'warning', info: 'strong', neutral: 'soft' };

/** How the workspace's clips or posts split by state: one bar, with the counts in its legend. */
function StateCounts({ states, empty, label }: { states: Record<string, number>; empty: string; label: string }) {
  const entries = Object.entries(states).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <SplitBar
      label={label}
      parts={entries.map(([state, n]) => ({ key: state, label: humanize(state), value: n, tone: BAR_TONE[statusTone(state)] }))}
    />
  );
}

/** Extra clips for this month only: a make-good when something went wrong. They are gone when a new month starts. */
function ExtraClips({ workspaceId, name, onGiven }: { workspaceId: string; name: string; onGiven: () => void }) {
  const { token, notify } = useAuth();
  const [amount, setAmount] = useState('5');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const clips = Number(amount);
  const valid = Number.isInteger(clips) && clips >= 1 && clips <= 500;

  async function give() {
    if (!token || !valid) return;
    setBusy(true);
    const res = await apiRequest<{ clipLimit: number; resumedRecordings: number }>(`/api/v1/admin/workspaces/${workspaceId}/extra-clips`, { method: 'POST', token, body: { clips } });
    setBusy(false);
    setConfirming(false);
    if (!res.ok) { notify(friendlyError(res.json.error, 'Could not add the clips. Try again.'), 'error'); return; }
    const resumed = res.json.data?.resumedRecordings ?? 0;
    notify(`${name} has ${formatNumber(clips)} more ${clips === 1 ? 'clip' : 'clips'} this month.${resumed ? ` ${formatNumber(resumed)} held ${resumed === 1 ? 'recording continues' : 'recordings continue'}.` : ''}`, 'success');
    onGiven();
  }

  return (
    <form className="space-y-3 rounded-md border border-border p-3" onSubmit={(e) => { e.preventDefault(); if (valid) setConfirming(true); }}>
      <p className="text-xs text-muted-foreground">For this month only, and nobody is charged. They are not told.</p>
      {confirming ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs">Give {name} {formatNumber(clips)} extra {clips === 1 ? 'clip' : 'clips'}?</p>
          <div className="flex gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>Keep as is</Button>
            <Button type="button" size="sm" onClick={() => void give()} pending={busy}>Give clips</Button>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <Input aria-label="Number of extra clips" type="number" min={1} max={500} step={1} value={amount} onChange={(e) => setAmount(e.target.value)} className="h-9 w-24" />
          <Button type="submit" size="sm" variant="outline" disabled={!valid}>Give clips</Button>
        </div>
      )}
    </form>
  );
}

function WorkspaceDrawer({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
  const { token, notify, workspace: currentWorkspace, refreshSession } = useAuth();
  const detail = useAdminData<WorkspaceDetail>(id ? `/api/v1/admin/console/workspaces/${id}` : null);
  const w = detail.status === 'ready' || detail.status === 'error' ? detail.data : null;

  const [planTier, setPlanTier] = useState('FREE');
  const [billingStatus, setBillingStatus] = useState('ACTIVE');
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);

  // The form starts from the workspace's current plan whenever it (re)loads.
  useEffect(() => {
    if (!w) return;
    setPlanTier(w.planTier);
    setBillingStatus(w.subscriptionStatus);
    setConfirming(false);
  }, [w]);

  const changed = Boolean(w && (planTier !== w.planTier || billingStatus !== w.subscriptionStatus));

  async function save() {
    if (!token || !w) return;
    setSaving(true);
    const res = await apiRequest(`/api/v1/admin/workspaces/${w.id}/plan`, {
      method: 'PATCH', token, body: { planTier, subscriptionStatus: billingStatus },
    });
    setSaving(false);
    setConfirming(false);
    if (!res.ok) {
      notify(friendlyError(res.json.error, 'Could not change the plan. Try again.'), 'error');
      return;
    }
    // Your own workspace's plan shows in the sidebar and Billing; refresh them too.
    if (w.id === currentWorkspace?.id) await refreshSession();
    notify(`${w.name} is now on the ${planLabel(planTier)} plan (${subscriptionLabel(billingStatus).label.toLowerCase()}).`, 'success');
    onChanged();
    void detail.reload();
  }

  const billing = w ? workspaceBillingLabel(w) : null;

  return (
    <DetailDrawer
      open={id !== null}
      onClose={onClose}
      title={w ? w.name : 'Workspace'}
      subtitle={w && billing ? (
        <span className="flex flex-wrap items-center gap-2">
          <span>{planLabel(w.planTier)} plan</span>
          <StatusBadge tone={billing.tone} size="sm">{billing.label}</StatusBadge>
        </span>
      ) : undefined}
    >
      <DataBoundary state={detail} loading={<LoadingPanel label="Loading this workspace" rows={6} />}>
        {(d) => {
          const owner = d.members.find((m) => m.role === 'OWNER');
          return (
            <>
              <FactList
                items={[
                  { label: 'Owner', value: owner ? `${owner.name || 'No name given'} · ${owner.email}` : 'No owner' },
                  { label: 'Created', value: formatDate(d.createdAt) },
                  { label: 'Monthly value', value: <span className="font-mono">{formatUsd(d.mrrUsd)}{d.given ? <span className="text-muted-foreground"> · given, not charged</span> : null}</span> },
                  { label: 'Linked to Creem', value: d.hasBillingCustomer ? (d.hasBillingSubscription ? 'Yes, with a subscription' : 'Yes, no subscription') : 'No' },
                  { label: 'Paid through', value: d.hasBillingSubscription || d.billingEventAt ? billingSourceLabel(d.billingProviderMode) : 'Nothing paid yet' },
                  { label: 'Last billing change', value: d.billingEventAt ? formatDateTime(d.billingEventAt) : 'None recorded' },
                  { label: 'Posts automatically', value: d.autoPublishEnabled ? 'On' : 'Off' },
                  ...(d.primaryPlatform ? [{ label: 'Main platform', value: humanize(d.primaryPlatform) }] : []),
                  {
                    label: 'Deletion scheduled',
                    value: d.deletionScheduledAt ? <span className="text-warning">Will be deleted {formatDate(d.deletionScheduledAt)}</span> : 'No',
                  },
                  { label: 'Reference ID', value: <span className="font-mono text-xs">{d.slug}</span> },
                ]}
              />

              <DrawerSection title="Usage this month" icon={Gauge}>
                <div className="space-y-3 rounded-md border border-border p-3">
                  <UsageBar used={d.clipsUsedThisPeriod} limit={d.monthlyClipLimit} wide />
                  <p className="font-mono text-xs text-muted-foreground">
                    {formatDuration(d.analysisSecondsUsed)} of recordings checked
                    {d.periodResetAt ? ` · counting since ${formatDate(d.periodResetAt)}` : ''}
                    {d.bonusClips ? ` · ${formatNumber(d.bonusClips)} extra clips this month` : ''}
                  </p>
                  <p className="font-mono text-xs text-muted-foreground">
                    {formatNumber(d.counts.creators)} creators · {formatNumber(d.counts.socialAccounts)} connected accounts · {formatNumber(d.counts.clips)} clips · {formatNumber(d.counts.publishPosts)} posts
                  </p>
                </div>
              </DrawerSection>

              <DrawerSection title="Give extra clips">
                <ExtraClips workspaceId={d.id} name={d.name} onGiven={() => { onChanged(); void detail.reload(); }} />
              </DrawerSection>

              <DrawerSection title="Clips by state" icon={Activity}>
                <Link href={`/admin/operations?state=&workspace=${d.id}`} className="mb-2 inline-block text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground">See their work in Clip processing</Link>
                <StateCounts states={d.clipStates} empty="No clips yet." label="Clips by state" />
              </DrawerSection>
              <DrawerSection title="Posts by state">
                <StateCounts states={d.postStates} empty="No posts yet." label="Posts by state" />
              </DrawerSection>

              <DrawerSection title="Members" count={d.members.length} icon={Users}>
                {d.members.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No members.</p>
                ) : (
                  <ul className="divide-y divide-border rounded-md border border-border">
                    {d.members.map((m) => {
                      const acc = accountLabel(m.status);
                      return (
                        <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                          <div className="min-w-0">
                            <div className="truncate font-medium">{m.name || 'No name given'}</div>
                            <div className="truncate text-xs text-muted-foreground">{m.email}</div>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs text-muted-foreground">{MEMBER_ROLE[m.role] ?? humanize(m.role)}</span>
                            {m.status !== 'ACTIVE' && <StatusBadge tone={acc.tone} size="sm">{acc.label}</StatusBadge>}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </DrawerSection>

              <DrawerSection title="Recent payments" icon={CreditCard}>
                {d.invoices.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No payments recorded for this workspace.</p>
                ) : (
                  <ul className="divide-y divide-border rounded-md border border-border">
                    {d.invoices.map((inv) => {
                      const st = invoiceLabel(inv.status);
                      return (
                        <li key={inv.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                          <div className="min-w-0">
                            <div className="font-mono tabular-nums">{formatMoney(inv.amountCents, inv.currency)}</div>
                            <div className="font-mono text-xs text-muted-foreground">
                              {formatDate(inv.createdAt)} · {planLabel(inv.planTier)} · {billingSourceLabel(inv.providerMode)}
                            </div>
                          </div>
                          <StatusBadge tone={st.tone} size="sm">{st.label}</StatusBadge>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </DrawerSection>

              <DrawerSection title="Support requests" count={d.tickets.length} icon={LifeBuoy}>
                {d.tickets.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No support requests.</p>
                ) : (
                  <ul className="divide-y divide-border rounded-md border border-border">
                    {d.tickets.map((t) => {
                      const st = ticketStatusLabel(t.status);
                      const pr = priorityLabel(t.priority);
                      return (
                        <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                          <div className="min-w-0">
                            <div className="truncate">{t.subject}</div>
                            <div className="font-mono text-xs text-muted-foreground">{formatDate(t.createdAt)}</div>
                          </div>
                          <div className="flex gap-1.5">
                            {t.priority === 'HIGH' && <StatusBadge tone={pr.tone} size="sm">{pr.label}</StatusBadge>}
                            <StatusBadge tone={st.tone} size="sm">{st.label}</StatusBadge>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </DrawerSection>

              <DrawerSection title="Recent activity">
                {d.activity.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Nothing recorded yet.</p>
                ) : (
                  <ul className="divide-y divide-border rounded-md border border-border">
                    {d.activity.map((a) => (
                      <li key={a.id} className="flex items-baseline justify-between gap-3 px-3 py-2 text-sm">
                        <span className="min-w-0">{humanize(a.action)}</span>
                        <span className="shrink-0 font-mono text-xs text-muted-foreground" title={formatDateTime(a.createdAt)}>{timeAgo(a.createdAt)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </DrawerSection>

              <DrawerSection title="Change plan">
                <form
                  className="space-y-3 rounded-md border border-border p-3"
                  onSubmit={(e) => { e.preventDefault(); if (changed) setConfirming(true); }}
                >
                  <p className="text-xs text-muted-foreground">
                    Takes effect right away. Nothing is charged and Creem is not told, so use this for fixes and gifts.
                  </p>
                  {d.hasBillingSubscription && (
                    <p className="text-xs text-warning">
                      This workspace has a running Creem subscription. Creem keeps charging for it, and its next payment sets the plan back.
                      To change what they pay, change or cancel the subscription in Creem.
                    </p>
                  )}
                  <div className="flex flex-wrap gap-3">
                    <label className="flex flex-col gap-1">
                      <span className="font-mono text-xs text-muted-foreground">Plan</span>
                      <select
                        value={planTier}
                        onChange={(e) => { setPlanTier(e.target.value); setConfirming(false); }}
                        className="h-9 rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {PLANS.map((p) => <option key={p} value={p}>{planLabel(p)}</option>)}
                      </select>
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="font-mono text-xs text-muted-foreground">Billing status</span>
                      <select
                        value={billingStatus}
                        onChange={(e) => { setBillingStatus(e.target.value); setConfirming(false); }}
                        className="h-9 rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {BILLING_STATUSES.map((s) => <option key={s} value={s}>{subscriptionLabel(s).label}</option>)}
                      </select>
                    </label>
                  </div>
                  {confirming ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                      <p className="text-xs">
                        Move {d.name} from {planLabel(d.planTier)} ({subscriptionLabel(d.subscriptionStatus).label.toLowerCase()}) to{' '}
                        {planLabel(planTier)} ({subscriptionLabel(billingStatus).label.toLowerCase()})?
                      </p>
                      <div className="flex gap-2">
                        <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={saving}>Keep as is</Button>
                        <Button type="button" size="sm" onClick={() => void save()} disabled={saving}>{saving ? 'Saving…' : 'Yes, change it'}</Button>
                      </div>
                    </div>
                  ) : (
                    <Button type="submit" size="sm" disabled={!changed}>Save</Button>
                  )}
                </form>
              </DrawerSection>
            </>
          );
        }}
      </DataBoundary>
    </DetailDrawer>
  );
}
