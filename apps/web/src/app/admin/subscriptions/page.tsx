'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Plug, Receipt, SearchX, Wallet } from 'lucide-react';
import { StatusBadge } from '@/components/ui/status-badge';
import { billingSourceLabel, invoiceLabel, planLabel, subscriptionLabel } from '@/components/admin/admin-labels';
import {
  AdminPage, DataBoundary, DataTable, EmptyState, LoadingPanel, LoadingSheet, Panel, Pagination, RefreshControl,
  Segmented, SelectFilter, SpecSheet, Td, Th, Toolbar, queryString, useAdminData,
} from '@/components/admin/console/kit';
import { countryName, formatDate, formatMoney, formatNumber, formatUsd } from '@/components/admin/console/format';

// Shape from apps/api/src/admin-console-routes.ts (GET /api/v1/admin/console/billing).
interface BillingData {
  summary: {
    mrrUsd: number;
    active: number;
    pastDue: number;
    cancelledLast30d: number;
    byPlan: Array<{ tier: string; name: string; priceMonthlyUsd: number; active: number; mrrUsd: number }>;
    paymentsConfigured: boolean;
  };
  subscriptions: Array<{
    id: string;
    name: string;
    planTier: string;
    subscriptionStatus: string;
    billingProviderMode: string;
    ownerEmail: string | null;
    lastPayment: { createdAt: string; amountCents: number; currency: string } | null;
    billingEventAt: string | null;
    createdAt: string;
    mrrUsd: number;
  }>;
  payments: {
    items: Array<{
      id: string;
      planTier: string;
      amountCents: number;
      currency: string;
      status: string;
      providerMode: string;
      country: string | null;
      createdAt: string;
      workspace: { id: string; name: string } | null;
    }>;
    total: number;
    page: number;
    pageSize: number;
  };
}

/** The API returns at most this many subscriptions. */
const SUBSCRIPTION_CAP = 200;

const SUB_STATUS_OPTIONS = [
  { value: '', label: 'All' },
  { value: 'ACTIVE', label: 'Paid up' },
  { value: 'PAST_DUE', label: 'Payment overdue' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

const PLAN_OPTIONS = [
  { value: '', label: 'Any plan' },
  ...['STARTER', 'PRO', 'ENTERPRISE', 'FREE'].map((p) => ({ value: p, label: planLabel(p) })),
];

const PAYMENT_STATUS_OPTIONS = [
  { value: '', label: 'All' },
  { value: 'PAID', label: 'Paid' },
  { value: 'FAILED', label: 'Failed' },
  { value: 'REFUNDED', label: 'Refunded' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

export default function AdminBillingPage() {
  const [subStatus, setSubStatus] = useState('');
  const [plan, setPlan] = useState('');
  const [paymentStatus, setPaymentStatus] = useState('');
  const [paging, setPaging] = useState({ key: '', page: 1 });
  const page = paging.key === paymentStatus ? paging.page : 1;

  // Separate reads of the same endpoint, so changing one table's filters does not blank the figures or the other table.
  const overview = useAdminData<BillingData>('/api/v1/admin/console/billing');
  const subs = useAdminData<BillingData>(`/api/v1/admin/console/billing${queryString({ status: subStatus, plan })}`);
  const pays = useAdminData<BillingData>(`/api/v1/admin/console/billing${queryString({ paymentStatus, page })}`);
  const configured = overview.data?.summary.paymentsConfigured ?? true;
  const subsFiltered = Boolean(subStatus || plan);

  function refreshAll() {
    void overview.reload();
    void subs.reload();
    void pays.reload();
  }

  return (
    <AdminPage
      title="Billing"
      description="Monthly revenue at plan prices, who is paying, and every payment that came in."
      actions={(
        <RefreshControl
          updatedAt={overview.updatedAt}
          refreshing={overview.refreshing || subs.refreshing || pays.refreshing}
          onRefresh={refreshAll}
        />
      )}
    >
      <DataBoundary state={overview} loading={<><LoadingSheet count={4} /><LoadingPanel label="Loading plans" rows={4} /></>}>
        {(data) => <Summary summary={data.summary} />}
      </DataBoundary>

      {overview.status !== 'forbidden' && (
        <>
          <Panel
            title="Subscriptions"
            meta={subs.data
              ? subs.data.subscriptions.length >= SUBSCRIPTION_CAP
                ? `first ${SUBSCRIPTION_CAP} shown`
                : `${formatNumber(subs.data.subscriptions.length)} workspaces`
              : undefined}
          >
            <div className="border-b border-border px-4 py-2.5">
              <Toolbar>
                <Segmented label="Billing status" value={subStatus} options={SUB_STATUS_OPTIONS} onChange={setSubStatus} />
                <SelectFilter label="Plan" value={plan} options={PLAN_OPTIONS} onChange={setPlan} />
              </Toolbar>
            </div>
            <DataBoundary state={subs} loading={<LoadingPanel className="m-4" label="Loading subscriptions" rows={6} />}>
              {(data) => (
                <SubscriptionsTable
                  rows={data.subscriptions}
                  configured={configured}
                  filtered={subsFiltered}
                  onClear={() => { setSubStatus(''); setPlan(''); }}
                />
              )}
            </DataBoundary>
          </Panel>

          <Panel
            title="Payments"
            meta={pays.data ? `${formatNumber(pays.data.payments.total)} recorded` : undefined}
            actions={(
              <Segmented
                label="Payment status"
                value={paymentStatus}
                options={PAYMENT_STATUS_OPTIONS}
                onChange={(value) => { setPaymentStatus(value); setPaging({ key: value, page: 1 }); }}
              />
            )}
          >
            <DataBoundary state={pays} loading={<LoadingPanel className="m-4" label="Loading payments" rows={6} />}>
              {(data) => (
                <PaymentsTable
                  data={data}
                  configured={configured}
                  filtered={Boolean(paymentStatus)}
                  onClear={() => setPaymentStatus('')}
                  onPage={(next) => setPaging({ key: paymentStatus, page: next })}
                />
              )}
            </DataBoundary>
          </Panel>
        </>
      )}
    </AdminPage>
  );
}

function Summary({ summary }: { summary: BillingData['summary'] }) {
  return (
    <>
      {!summary.paymentsConfigured && (
        <div role="note" className="flex items-start gap-3 rounded-md border border-border bg-card px-4 py-3 text-sm">
          <Plug aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <p className="min-w-0 flex-1">
            Dodo Payments is not connected yet, so no real payments arrive. Connect it in{' '}
            <Link href="/admin/integrations" className="font-medium underline underline-offset-2">Connected services</Link>.
          </p>
        </div>
      )}

      <SpecSheet
        items={[
          { label: 'Monthly recurring revenue', value: formatUsd(summary.mrrUsd), note: 'at plan prices, paid-up workspaces' },
          { label: 'Paying workspaces', value: formatNumber(summary.active), note: 'on a paid plan and paid up' },
          {
            label: 'Payment overdue',
            value: formatNumber(summary.pastDue),
            note: summary.pastDue > 0 ? 'workspaces behind on payment' : 'nobody behind on payment',
            tone: summary.pastDue > 0 ? 'danger' : 'default',
          },
          { label: 'Cancelled, last 30 days', value: formatNumber(summary.cancelledLast30d), note: 'cancelled payments recorded' },
        ]}
      />

      <Panel title="Plans" meta="list prices, paid-up workspaces only">
        <DataTable label="Revenue per plan">
          <thead>
            <tr>
              <Th>Plan</Th>
              <Th align="right">Price a month</Th>
              <Th align="right">Paid up</Th>
              <Th align="right">Monthly value</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {summary.byPlan.map((row) => (
              <tr key={row.tier}>
                <Td className="font-medium">{row.name}</Td>
                <Td align="right" className="font-mono text-[11px]">{formatUsd(row.priceMonthlyUsd)}</Td>
                <Td align="right" className="font-mono text-[11px]">{formatNumber(row.active)}</Td>
                <Td align="right" className="font-mono text-[11px]">{formatUsd(row.mrrUsd)}</Td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      </Panel>
    </>
  );
}

function SubscriptionsTable({
  rows, configured, filtered, onClear,
}: { rows: BillingData['subscriptions']; configured: boolean; filtered: boolean; onClear: () => void }) {
  if (rows.length === 0) {
    return filtered ? (
      <EmptyState
        compact
        className="m-4"
        icon={SearchX}
        title="No subscription matches"
        description="Nothing has this plan and billing status. Clear the filters to see every subscription."
        action={{ label: 'Clear filters', onClick: onClear }}
      />
    ) : (
      <EmptyState
        compact
        className="m-4"
        icon={Wallet}
        title="No paid subscriptions yet"
        description={configured
          ? 'Workspaces on a paid plan, or with a billing problem, appear here. Check the workspaces list to see who is on Free.'
          : 'Workspaces on a paid plan appear here once Dodo Payments is connected and the first customer upgrades.'}
        action={configured ? { label: 'Open workspaces', href: '/admin/workspaces' } : { label: 'Connect Dodo Payments', href: '/admin/integrations' }}
      />
    );
  }
  return (
    <DataTable label="Subscriptions">
      <thead>
        <tr>
          <Th>Workspace</Th>
          <Th>Plan</Th>
          <Th>Billing</Th>
          <Th>Last payment</Th>
          <Th align="right">Monthly value</Th>
        </tr>
      </thead>
      <tbody className="divide-y divide-border">
        {rows.map((s) => {
          const billing = subscriptionLabel(s.subscriptionStatus);
          return (
            <tr key={s.id}>
              <Td>
                <Link href="/admin/workspaces" className="font-medium outline-none hover:underline focus-visible:rounded focus-visible:ring-2 focus-visible:ring-ring">
                  {s.name}
                </Link>
                <div className="text-xs text-muted-foreground">{s.ownerEmail ?? 'No owner'}</div>
              </Td>
              <Td className="whitespace-nowrap">{planLabel(s.planTier)}</Td>
              <Td><StatusBadge tone={billing.tone} size="sm">{billing.label}</StatusBadge></Td>
              <Td className="whitespace-nowrap font-mono text-[11px]">
                {s.lastPayment ? (
                  <>
                    {formatMoney(s.lastPayment.amountCents, s.lastPayment.currency)}{' '}
                    <span className="text-muted-foreground">· {formatDate(s.lastPayment.createdAt)}</span>
                  </>
                ) : <span className="text-muted-foreground">None yet</span>}
              </Td>
              <Td align="right" className="font-mono text-[11px]">{formatUsd(s.mrrUsd)}</Td>
            </tr>
          );
        })}
      </tbody>
    </DataTable>
  );
}

function PaymentsTable({
  data, configured, filtered, onClear, onPage,
}: { data: BillingData; configured: boolean; filtered: boolean; onClear: () => void; onPage: (page: number) => void }) {
  const { payments } = data;
  if (payments.items.length === 0) {
    return filtered ? (
      <EmptyState
        compact
        className="m-4"
        icon={SearchX}
        title="No payments with this status"
        description="Show every status to see all recorded payments."
        action={{ label: 'Show all payments', onClick: onClear }}
      />
    ) : (
      <EmptyState
        compact
        className="m-4"
        icon={Receipt}
        title="No payments yet"
        description={configured
          ? 'Each time a workspace pays for a plan, the payment shows up here.'
          : 'Payments arrive here once Dodo Payments is connected and a customer pays.'}
        action={configured ? undefined : { label: 'Connect Dodo Payments', href: '/admin/integrations' }}
      />
    );
  }
  return (
    <>
      <DataTable label="Payments">
        <thead>
          <tr>
            <Th>Date</Th>
            <Th>Workspace</Th>
            <Th>Plan</Th>
            <Th align="right">Amount</Th>
            <Th>Status</Th>
            <Th>Source</Th>
            <Th>Country</Th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {payments.items.map((p) => {
            const st = invoiceLabel(p.status);
            return (
              <tr key={p.id}>
                <Td className="whitespace-nowrap font-mono text-[11px] text-muted-foreground">{formatDate(p.createdAt)}</Td>
                <Td className="font-medium">{p.workspace?.name ?? 'Deleted workspace'}</Td>
                <Td className="whitespace-nowrap">{planLabel(p.planTier)}</Td>
                <Td align="right" className="whitespace-nowrap font-mono text-[11px]">{formatMoney(p.amountCents, p.currency)}</Td>
                <Td><StatusBadge tone={st.tone} size="sm">{st.label}</StatusBadge></Td>
                <Td className="whitespace-nowrap text-xs text-muted-foreground">{billingSourceLabel(p.providerMode)}</Td>
                <Td className="whitespace-nowrap text-xs text-muted-foreground">{p.country ? countryName(p.country) : '—'}</Td>
              </tr>
            );
          })}
        </tbody>
      </DataTable>
      <Pagination page={payments.page} pageSize={payments.pageSize} total={payments.total} onPage={onPage} />
    </>
  );
}
