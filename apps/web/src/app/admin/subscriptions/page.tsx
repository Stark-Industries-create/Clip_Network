'use client';

import React, { useEffect, useState } from 'react';
import { Receipt } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { AppShell } from '@/components/layout/AppShell';
import { AdminSubnav } from '@/components/admin/AdminSubnav';
import { billingSourceLabel, invoiceLabel, planLabel } from '@/components/admin/admin-labels';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

interface RevenuePayload {
  kpis: {
    mrrUsd: number;
    collectedRevenueUsd: number;
    payingWorkspaces: number;
    pastDueWorkspaces: number;
  };
  planEconomics: Array<{
    tier: string;
    name: string;
    workspaces: number;
    activeWorkspaces: number;
    mrrUsd: number;
    clipsUsed: number;
    estCogsUsd: number;
    grossProfitUsd: number;
  }>;
  invoices: Array<{
    id: string;
    externalEventId: string;
    planTier: string;
    amountCents: number;
    currency: string;
    status: string;
    providerMode: string;
    createdAt: string;
    workspace?: { name: string };
  }>;
}

export default function AdminSubscriptionsPage() {
  const { token } = useAuth();
  const [data, setData] = useState<RevenuePayload | null>(null);

  useEffect(() => {
    if (!token) return;
    void apiRequest<RevenuePayload>('/api/v1/admin/control-center', { token }).then((res) => {
      if (res.ok && res.json.data) setData(res.json.data);
    });
  }, [token]);

  return (
    <AppShell
      title="Revenue & plans"
      subtitle="Recent payments, monthly revenue, and what each plan earns after the cost of making clips."
      breadcrumb="Admin / Revenue & plans"
      requireSuperAdmin
    >
      <AdminSubnav />

      {!data ? (
        <p role="status" className="text-xs text-muted-foreground">Loading revenue…</p>
      ) : (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { label: 'Monthly revenue (estimate)', value: `$${data.kpis.mrrUsd.toLocaleString()}` },
              { label: 'Collected so far', value: `$${data.kpis.collectedRevenueUsd.toLocaleString()}` },
              { label: 'Paying workspaces', value: data.kpis.payingWorkspaces },
              { label: 'Payment overdue', value: data.kpis.pastDueWorkspaces },
            ].map((k) => (
              <div key={k.label} className="space-y-1 rounded-lg border border-border bg-card/60 p-4">
                <div className="font-mono text-[11px] text-muted-foreground">{k.label}</div>
                <div className="font-display text-2xl font-semibold tabular-nums">{k.value}</div>
              </div>
            ))}
          </div>

          <section className="overflow-hidden rounded-lg border border-border bg-card">
            <h2 className="border-b border-border px-5 py-3.5 font-display text-sm font-semibold">
              Recent payments <span className="tabular-nums text-muted-foreground">({data.invoices.length})</span>
            </h2>
            {data.invoices.length === 0 ? (
              <EmptyState
                compact
                icon={Receipt}
                className="m-4"
                title="No payments yet"
                description="Each time a workspace pays for a plan, the payment shows up here."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-border">
                    <tr className="font-mono text-[11px] text-muted-foreground">
                      <th className="p-3.5 font-normal">Workspace</th>
                      <th className="p-3.5 font-normal">Plan</th>
                      <th className="p-3.5 font-normal">Amount</th>
                      <th className="p-3.5 font-normal">Paid through</th>
                      <th className="p-3.5 font-normal">Status</th>
                      <th className="p-3.5 font-normal">Reference ID</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border tabular-nums">
                    {data.invoices.map((inv) => {
                      const status = invoiceLabel(inv.status);
                      return (
                        <tr key={inv.id}>
                          <td className="p-3.5 font-medium">{inv.workspace?.name ?? '—'}</td>
                          <td className="p-3.5">{planLabel(inv.planTier)}</td>
                          <td className="p-3.5">${(inv.amountCents / 100).toFixed(2)} {inv.currency}</td>
                          <td className="p-3.5 text-[11px] text-muted-foreground">{billingSourceLabel(inv.providerMode)}</td>
                          <td className="p-3.5">
                            <StatusBadge tone={status.tone} size="sm">{status.label}</StatusBadge>
                          </td>
                          <td className="p-3.5 font-mono text-[11px] text-muted-foreground">{inv.externalEventId}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="overflow-hidden rounded-lg border border-border bg-card">
            <div className="border-b border-border px-5 py-3.5">
              <h2 className="font-display text-sm font-semibold">What each plan earns</h2>
              <p className="text-[11px] text-muted-foreground">Making cost is an estimate of about $0.013 per clip.</p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border">
                  <tr className="font-mono text-[11px] text-muted-foreground">
                    <th className="p-3.5 font-normal">Plan</th>
                    <th className="p-3.5 font-normal">Paying / all workspaces</th>
                    <th className="p-3.5 font-normal">Clips made</th>
                    <th className="p-3.5 font-normal">Monthly revenue</th>
                    <th className="p-3.5 font-normal">Making cost</th>
                    <th className="p-3.5 font-normal">Left after cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border tabular-nums">
                  {data.planEconomics.map((row) => (
                    <tr key={row.tier}>
                      <td className="p-3.5 font-medium">{row.name}</td>
                      <td className="p-3.5">{row.activeWorkspaces} / {row.workspaces}</td>
                      <td className="p-3.5">{row.clipsUsed.toLocaleString()}</td>
                      <td className="p-3.5">${row.mrrUsd.toLocaleString()}</td>
                      <td className="p-3.5 text-muted-foreground">${row.estCogsUsd.toFixed(2)}</td>
                      <td className="p-3.5 font-semibold">${row.grossProfitUsd.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </AppShell>
  );
}
