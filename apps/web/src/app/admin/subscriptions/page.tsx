'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Plug, Receipt, SearchX, Wallet } from 'lucide-react';
import { StatusBadge } from '@/components/ui/status-badge';
import { billingSourceLabel, invoiceLabel, planLabel, subscriptionLabel } from '@/components/admin/admin-labels';
import {
  AdminPage, CHART, DataBoundary, DataTable, EmptyState, Frame, LoadingPanel, LoadingSheet, Pagination, RefreshControl, Section,
  Segmented, SelectFilter, ShareBar, StatStrip, Td, Th, Toolbar, queryString, toStats, useAdminData,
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
      <DataBoundary state={overview} loading={<Section title="Revenue"><LoadingSheet count={4} /></Section>}>
        {(data) => <Summary summary={data.summary} />}
      </DataBoundary>

      {overview.status !== 'forbidden' && (
        <>
          <Section
            title="Subscriptions"
            count={subs.data
              ? subs.data.subscriptions.length >= SUBSCRIPTION_CAP
                ? `first ${SUBSCRIPTION_CAP} shown`
                : `${formatNumber(subs.data.subscriptions.length)} workspaces`
              : undefined}
          >
            <Toolbar>
              <Segmented label="Billing status" value={subStatus} options={SUB_STATUS_OPTIONS} onChange={setSubStatus} />
              <SelectFilter label="Plan" value={plan} options={PLAN_OPTIONS} onChange={setPlan} />
            </Toolbar>
            <DataBoundary state={subs} loading={<LoadingPanel label="Loading subscriptions" rows={6} />}>
              {(data) => (
                <Frame>
                  <SubscriptionsTable
                    rows={data.subscriptions}
                    configured={configured}
                    filtered={subsFiltered}
                    onClear={() => { setSubStatus(''); setPlan(''); }}
                  />
                </Frame>
              )}
            </DataBoundary>
          </Section>

          <Section
            title="Payments"
            count={pays.data ? `${formatNumber(pays.data.payments.total)} recorded` : undefined}
          >
            <Toolbar>
              <Segmented
                label="Payment status"
                value={paymentStatus}
                options={PAYMENT_STATUS_OPTIONS}
                onChange={(value) => { setPaymentStatus(value); setPaging({ key: value, page: 1 }); }}
              />
            </Toolbar>
            <DataBoundary state={pays} loading={<LoadingPanel label="Loading payments" rows={6} />}>
              {(data) => (
                <Frame>
                  <PaymentsTable
                    data={data}
                    configured={configured}
                    filtered={Boolean(paymentStatus)}
                    onClear={() => setPaymentStatus('')}
                    onPage={(next) => setPaging({ key: paymentStatus, page: next })}
                  />
                </Frame>
              )}
            </DataBoundary>
          </Section>

          {/* Plan prices are reference figures, so they come last. Errors and access show once, in the Revenue section. */}
          {overview.status === 'loading' && <Section title="Plans"><LoadingPanel label="Loading plans" rows={4} /></Section>}
          {overview.data && <PlansSection byPlan={overview.data.summary.byPlan} />}
        </>
      )}
    </AdminPage>
  );
}

function Summary({ summary }: { summary: BillingData['summary'] }) {
  return (
    <Section title="Revenue">
      {!summary.paymentsConfigured && (
        <div role="note" className="flex items-start gap-3 rounded-lg border border-border surface px-4 py-3 text-sm">
          <Plug aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <p className="min-w-0 flex-1">
            Dodo Payments is not connected yet, so no real payments arrive. Connect it in{' '}
            <Link href="/admin/integrations" className="font-medium underline underline-offset-2">Connected services</Link>.
          </p>
        </div>
      )}

      <StatStrip
        stats={toStats([
          { label: 'Value of paid plans', value: formatUsd(summary.mrrUsd), note: 'a month at list price, given plans included' },
          { label: 'Paying workspaces', value: formatNumber(summary.active), note: 'on a paid plan, given plans included' },
          {
            label: 'Payment overdue',
            value: formatNumber(summary.pastDue),
            note: summary.pastDue > 0 ? 'workspaces behind on payment' : 'nobody behind on payment',
            tone: summary.pastDue > 0 ? 'danger' : 'default',
          },
          { label: 'Cancelled, last 30 days', value: formatNumber(summary.cancelledLast30d), note: 'cancelled payments recorded' },
        ])}
      />
    </Section>
  );
}

function PlansSection({ byPlan }: { byPlan: BillingData['summary']['byPlan'] }) {
  const mrr = byPlan.reduce((sum, row) => sum + row.mrrUsd, 0);
  return (
    <Section title="Plans" count={formatNumber(byPlan.length)} description="List prices, paid-up workspaces only.">
      <Frame>
        <DataTable label="Revenue per plan">
          <thead>
            <tr>
              <Th>Plan</Th>
              <Th align="right">Price a month</Th>
              <Th align="right">Paid up</Th>
              <Th align="right">Monthly value</Th>
              <Th className="w-[24%]">Share of revenue</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {byPlan.map((row) => (
              <tr key={row.tier}>
                <Td className="font-medium">{row.name}</Td>
                <Td align="right" className="font-mono text-xs">{formatUsd(row.priceMonthlyUsd)}</Td>
                <Td align="right" className="font-mono text-xs">{formatNumber(row.active)}</Td>
                <Td align="right" className="font-mono text-xs">{formatUsd(row.mrrUsd)}</Td>
                <Td><ShareBar value={row.mrrUsd} total={mrr} color={CHART.good} showPct /></Td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      </Frame>
    </Section>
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
              <Td className="whitespace-nowrap font-mono text-xs">
                {s.lastPayment ? (
                  <>
                    {formatMoney(s.lastPayment.amountCents, s.lastPayment.currency)}{' '}
                    <span className="text-muted-foreground">· {formatDate(s.lastPayment.createdAt)}</span>
                  </>
                ) : <span className="text-muted-foreground">None yet</span>}
              </Td>
              <Td align="right" className="font-mono text-xs">{formatUsd(s.mrrUsd)}</Td>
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
                <Td className="whitespace-nowrap font-mono text-xs text-muted-foreground">{formatDate(p.createdAt)}</Td>
                <Td className="font-medium">{p.workspace?.name ?? 'Deleted workspace'}</Td>
                <Td className="whitespace-nowrap">{planLabel(p.planTier)}</Td>
                <Td align="right" className="whitespace-nowrap font-mono text-xs">{formatMoney(p.amountCents, p.currency)}</Td>
                <Td><StatusBadge tone={st.tone} size="sm">{st.label}</StatusBadge></Td>
                <Td className="whitespace-nowrap text-xs text-muted-foreground">{billingSourceLabel(p.providerMode)}</Td>
                <Td className="whitespace-nowrap text-xs text-muted-foreground">{p.country ? countryName(p.country) : 'Unknown'}</Td>
              </tr>
            );
          })}
        </tbody>
      </DataTable>
      <Pagination page={payments.page} pageSize={payments.pageSize} total={payments.total} onPage={onPage} />
    </>
  );
}
