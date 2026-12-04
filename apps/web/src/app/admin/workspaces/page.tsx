'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Building2, ChevronRight, SearchX } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { AppShell } from '@/components/layout/AppShell';
import { AdminSubnav } from '@/components/admin/AdminSubnav';
import { planLabel, subscriptionLabel } from '@/components/admin/admin-labels';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { Select } from '@/components/ui/select';

interface AdminWorkspace {
  id: string;
  name: string;
  slug: string;
  planTier: string;
  subscriptionStatus: string;
  clipsUsedThisPeriod: number;
  monthlyClipLimit: number;
  ownerEmail: string;
  ownerName: string;
  counts: { members: number; creators: number; socialAccounts: number; clips: number; publishPosts: number };
}

const PLANS = ['FREE', 'STARTER', 'PRO', 'ENTERPRISE'] as const;

export default function AdminWorkspacesPage() {
  const { token, notify, workspace: currentWorkspace, refreshSession } = useAuth();
  const [workspaces, setWorkspaces] = useState<AdminWorkspace[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [q, setQ] = useState('');

  const load = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<AdminWorkspace[]>('/api/v1/admin/workspaces', { token });
    if (res.ok && res.json.data) setWorkspaces(res.json.data);
    setLoaded(true);
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function overridePlan(workspaceId: string, planTier: string) {
    if (!token) return;
    const res = await apiRequest(`/api/v1/admin/workspaces/${workspaceId}/plan`, {
      method: 'PATCH',
      token,
      body: { planTier, subscriptionStatus: 'ACTIVE' },
    });
    if (res.ok) {
      await load();
      // Your own workspace's plan shows in the sidebar and Billing; refresh them too.
      if (workspaceId === currentWorkspace?.id) await refreshSession();
      notify(`Moved to the ${planLabel(planTier)} plan.`, 'success');
    }
  }

  const filtered = workspaces.filter(
    (w) =>
      !q.trim() ||
      w.name.toLowerCase().includes(q.toLowerCase()) ||
      w.ownerEmail.toLowerCase().includes(q.toLowerCase()),
  );

  return (
    <AppShell
      title="Workspaces"
      subtitle="Every customer workspace: who owns it, how many clips it has used this month, and its payment status."
      breadcrumb="Admin / Workspaces"
      requireSuperAdmin
    >
      <AdminSubnav />

      <div className="space-y-4">
        <Input
          placeholder="Search by workspace name or owner email…"
          aria-label="Search workspaces"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="max-w-sm h-9 text-xs"
        />

        {!loaded ? (
          <p role="status" className="text-xs text-muted-foreground">Loading workspaces…</p>
        ) : workspaces.length === 0 ? (
          <EmptyState icon={Building2} title="No workspaces yet" description="A workspace is created for every customer who signs up." />
        ) : filtered.length === 0 ? (
          <EmptyState
            compact
            icon={SearchX}
            title="No workspace matches"
            description="Try another name or the owner's email."
            action={{ label: 'Clear search', onClick: () => setQ('') }}
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border">
                <tr className="font-mono text-[11px] text-muted-foreground">
                  <th className="p-3.5 font-normal">Workspace</th>
                  <th className="p-3.5 font-normal">Owner</th>
                  <th className="p-3.5 font-normal">Contents</th>
                  <th className="p-3.5 font-normal">Clips this month</th>
                  <th className="p-3.5 font-normal">Payment</th>
                  <th className="p-3.5 text-right font-normal">Plan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border tabular-nums">
                {filtered.map((w) => {
                  const payment = subscriptionLabel(w.subscriptionStatus);
                  return (
                    <tr key={w.id} className="align-top">
                      <td className="p-3.5">
                        <div className="font-medium">{w.name}</div>
                        <div className="font-mono text-[11px] text-muted-foreground" title="Reference to quote to engineering">
                          Ref: {w.slug}
                        </div>
                      </td>
                      <td className="p-3.5 text-muted-foreground">{w.ownerEmail}</td>
                      <td className="p-3.5 text-[11px] text-muted-foreground">
                        {w.counts.creators} creators · {w.counts.clips} clips · {w.counts.publishPosts} posts
                      </td>
                      <td className="p-3.5">
                        {w.clipsUsedThisPeriod} of {w.monthlyClipLimit}
                      </td>
                      <td className="p-3.5">
                        <StatusBadge tone={payment.tone} size="sm">{payment.label}</StatusBadge>
                      </td>
                      <td className="p-3.5 text-right">
                        <div className="font-medium">{planLabel(w.planTier)}</div>
                        <details className="group mt-1 inline-block text-left">
                          <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-md py-0.5 text-[11px] text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
                            <ChevronRight aria-hidden className="h-3 w-3 transition-transform group-open:rotate-90" />
                            Change plan
                          </summary>
                          <div className="mt-2 w-56 space-y-2 rounded-md border border-border bg-background p-3">
                            <p className="text-[11px] text-muted-foreground">
                              Takes effect right away and marks the workspace as paid up. Nothing is charged.
                            </p>
                            <Select
                              aria-label={`Plan for ${w.name}`}
                              className="h-8 w-full rounded border border-input bg-background px-2 text-[11px]"
                              value={w.planTier}
                              onChange={(e) => overridePlan(w.id, e.target.value)}
                            >
                              {PLANS.map((p) => <option key={p} value={p}>{planLabel(p)}</option>)}
                            </Select>
                          </div>
                        </details>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </AppShell>
  );
}
