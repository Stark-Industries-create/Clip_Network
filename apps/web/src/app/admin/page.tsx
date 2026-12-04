'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { BarChart3, HeartPulse, RefreshCw } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge';
import { AppShell } from '@/components/layout/AppShell';
import { AdminSubnav } from '@/components/admin/AdminSubnav';
import { planLabel } from '@/components/admin/admin-labels';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';

interface ControlCenterData {
  kpis: {
    totalUsers: number;
    activeUsers: number;
    suspendedUsers: number;
    verifiedUsers: number;
    totalWorkspaces: number;
    payingWorkspaces: number;
    pastDueWorkspaces: number;
    mrrUsd: number;
    collectedRevenueUsd: number;
    activeSessionsCount: number;
    openTickets: number;
    highPriorityOpenTickets: number;
    monitoredCreatorsCount: number;
    detectedVideosCount: number;
    totalClips: number;
    completedClips: number;
    failedClips: number;
    pendingApprovalClips: number;
    compliancePassRatePct: number;
    avgClipDurationMs: number;
    totalPosts: number;
    publishedLivePosts: number;
    publishedSandboxPosts: number;
    failedPosts: number;
    blockedPosts: number;
    totalTrackedViews: number;
    estStorageMb: number;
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
  watchlist: Array<{
    workspaceId: string;
    workspaceName: string;
    ownerEmail: string;
    planTier: string;
    subscriptionStatus: string;
    quotaPct: number;
    clipsUsed: number;
    monthlyLimit: number;
    signal: string;
  }>;
  funnel: Array<{ eventName: string; count: number }>;
  integrations: Array<{ name: string; mode: string; live: boolean; detail: string }>;
}

/** The services the platform relies on, in the words staff use. */
const SERVICE_NAME: Record<string, string> = {
  Database: 'Customer data',
  'Paddle Billing': 'Payments (Paddle)',
  'Resend Email': 'Email (Resend)',
  'Postiz Publishing': 'Posting to social platforms',
  'S3 Object Storage': 'Video storage',
  'Channel Monitor Worker': 'Channel watching',
};

const SERVICE_STATE: Record<string, { label: string; detail: string; tone: StatusTone }> = {
  CONNECTED: { label: 'Working', detail: 'Customer data is saving normally.', tone: 'success' },
  PADDLE_PRODUCTION: { label: 'Live', detail: 'Customers are charged for real.', tone: 'success' },
  PADDLE_SANDBOX: { label: 'Test mode', detail: 'Payments are in test mode, so nobody is charged.', tone: 'warning' },
  NOT_CONFIGURED: { label: 'Not set up', detail: 'Add the payment details under Connected services.', tone: 'warning' },
  RESEND_LIVE: { label: 'Live', detail: 'Sign-up, password and invite emails are being sent.', tone: 'success' },
  SANDBOX_LOG: { label: 'Not sending', detail: 'Emails are not sent yet. Add the email details under Connected services.', tone: 'warning' },
  LIVE_OAUTH: { label: 'Live', detail: 'Posts go out to real social accounts.', tone: 'success' },
  SANDBOX_SIMULATED: { label: 'Practice only', detail: 'Posts are simulated and not really published.', tone: 'warning' },
  S3_LIVE: { label: 'Live', detail: 'Finished videos are saved to cloud storage.', tone: 'success' },
  LOCAL_SANDBOX: { label: 'Server only', detail: 'Videos are kept on the server itself. Ask engineering to connect cloud storage.', tone: 'warning' },
  POLLING_ACTIVE: { label: 'Running', detail: 'Watched channels are being checked for new streams.', tone: 'success' },
  IDLE: { label: 'Not started', detail: 'No channel has been checked yet.', tone: 'warning' },
};

function serviceState(intg: { mode: string; live: boolean; detail: string }) {
  const known = SERVICE_STATE[intg.mode];
  if (known && intg.mode === 'POLLING_ACTIVE' && intg.detail.startsWith('Last poll: ')) {
    const at = new Date(intg.detail.slice('Last poll: '.length));
    if (!Number.isNaN(at.getTime())) return { ...known, detail: `Last checked for new streams ${at.toLocaleString()}.` };
  }
  return known ?? { label: humanize(intg.mode), detail: '', tone: (intg.live ? 'success' : 'warning') as StatusTone };
}

const WATCH_SIGNAL: Record<string, { label: string; tone: StatusTone }> = {
  PAST_DUE: { label: 'Payment overdue', tone: 'danger' },
  CANCELLED: { label: 'Cancelled', tone: 'danger' },
  QUOTA_PRESSURE: { label: 'Near clip limit', tone: 'warning' },
};

const chartTooltip = {
  backgroundColor: 'hsl(var(--card))',
  borderColor: 'hsl(var(--border))',
  fontSize: '12px',
};

export default function AdminControlCenterOverviewPage() {
  const { token } = useAuth();
  const [data, setData] = useState<ControlCenterData | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    const res = await apiRequest<ControlCenterData>('/api/v1/admin/control-center', { token });
    if (res.ok && res.json.data) setData(res.json.data);
    setLoading(false);
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const milestones = (data?.funnel ?? []).map((f) => ({ label: humanize(f.eventName), count: f.count }));

  return (
    <AppShell
      title="Admin overview"
      subtitle="How customers, revenue and clip making are doing across every workspace."
      breadcrumb="Admin"
      requireSuperAdmin
      actions={
        <Button size="sm" onClick={load} disabled={loading}>
          <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden /> Refresh
        </Button>
      }
    >
      <AdminSubnav />

      {!data ? (
        <p role="status" className="text-xs text-muted-foreground">Loading the latest numbers…</p>
      ) : (
        <div className="space-y-6">
          {/* What staff act on comes first: workspaces that need a look, and services that are not fully on. */}
          <div className="grid gap-6 lg:grid-cols-12">
            <section className="lg:col-span-7 overflow-hidden rounded-lg border border-border bg-card">
              <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
                <h2 className="font-display text-sm font-semibold">
                  Workspaces to check on <span className="tabular-nums text-muted-foreground">({data.watchlist.length})</span>
                </h2>
                <Link href="/admin/workspaces" className="text-xs text-muted-foreground hover:text-foreground hover:underline">
                  All workspaces →
                </Link>
              </div>
              {data.watchlist.length === 0 ? (
                <EmptyState
                  compact
                  icon={HeartPulse}
                  className="m-4"
                  title="Every workspace looks healthy"
                  description="A workspace shows up here when a payment is overdue, it cancels, or it has used more than 80% of its monthly clips."
                />
              ) : (
                <div className="divide-y divide-border">
                  {data.watchlist.map((w) => {
                    const signal = WATCH_SIGNAL[w.signal] ?? { label: humanize(w.signal), tone: 'neutral' as StatusTone };
                    return (
                      <div key={w.workspaceId} className="flex items-center justify-between gap-3 px-5 py-3 text-xs">
                        <div className="min-w-0">
                          <div className="font-medium">{w.workspaceName}</div>
                          <div className="text-[11px] tabular-nums text-muted-foreground">
                            {w.ownerEmail} · {planLabel(w.planTier)} plan · {w.clipsUsed} of {w.monthlyLimit} clips used
                          </div>
                        </div>
                        <StatusBadge tone={signal.tone} size="sm">{signal.label}</StatusBadge>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="lg:col-span-5 overflow-hidden rounded-lg border border-border bg-card">
              <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
                <h2 className="font-display text-sm font-semibold">Services</h2>
                <Link href="/admin/integrations" className="text-xs text-muted-foreground hover:text-foreground hover:underline">
                  Connected services →
                </Link>
              </div>
              <div className="divide-y divide-border">
                {data.integrations.map((intg) => {
                  const state = serviceState(intg);
                  return (
                    <div key={intg.name} className="flex items-center justify-between gap-3 px-5 py-3 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium">{SERVICE_NAME[intg.name] ?? intg.name}</div>
                        {state.detail && <div className="text-[11px] text-muted-foreground">{state.detail}</div>}
                      </div>
                      <StatusBadge tone={state.tone} size="sm" dot>{state.label}</StatusBadge>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              {
                label: 'Active people / all accounts',
                value: `${data.kpis.activeUsers} / ${data.kpis.totalUsers}`,
                sub: `${data.kpis.verifiedUsers} confirmed their email · ${data.kpis.suspendedUsers} suspended`,
              },
              {
                label: 'Paying workspaces / all',
                value: `${data.kpis.payingWorkspaces} / ${data.kpis.totalWorkspaces}`,
                sub: `${data.kpis.pastDueWorkspaces} with a payment overdue`,
              },
              {
                label: 'Monthly revenue (estimate)',
                value: `$${data.kpis.mrrUsd.toLocaleString()}`,
                sub: `$${data.kpis.collectedRevenueUsd.toLocaleString()} collected from paid invoices`,
              },
              {
                label: 'Clips made',
                value: data.kpis.totalClips.toLocaleString(),
                sub: `${data.kpis.compliancePassRatePct}% passed the brand check · ${data.kpis.failedClips} failed · ${Math.round(data.kpis.avgClipDurationMs / 1000)}s average length`,
              },
              {
                label: 'Posts published / all',
                value: `${data.kpis.publishedLivePosts + data.kpis.publishedSandboxPosts} / ${data.kpis.totalPosts}`,
                sub: `${data.kpis.publishedLivePosts} real · ${data.kpis.publishedSandboxPosts} practice · ${data.kpis.failedPosts} failed`,
              },
              {
                label: 'Streams found',
                value: data.kpis.detectedVideosCount.toLocaleString(),
                sub: `from ${data.kpis.monitoredCreatorsCount} watched channels`,
              },
              {
                label: 'Signed in right now',
                value: `${data.kpis.activeSessionsCount}`,
                sub: `about ${data.kpis.estStorageMb} MB of finished clips stored`,
              },
              {
                label: 'Open support tickets',
                value: data.kpis.openTickets,
                sub: `${data.kpis.highPriorityOpenTickets} urgent`,
              },
            ].map((k) => (
              <div key={k.label} className="space-y-1 rounded-lg border border-border bg-card/60 p-4">
                <div className="font-mono text-[11px] text-muted-foreground">{k.label}</div>
                <div className="font-display text-2xl font-semibold tabular-nums">{k.value}</div>
                <div className="text-[11px] tabular-nums text-muted-foreground">{k.sub}</div>
              </div>
            ))}
          </div>

          <div className="grid gap-6 lg:grid-cols-12">
            <section className="lg:col-span-7 space-y-3 rounded-lg border border-border bg-card p-5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-sm font-semibold">Revenue and making costs by plan</h2>
                  <p className="text-[11px] text-muted-foreground">
                    Monthly revenue next to the estimated cost of making clips (about $0.013 per clip).
                  </p>
                </div>
                <Link href="/admin/subscriptions" className="shrink-0 text-xs text-muted-foreground hover:text-foreground hover:underline">
                  Plan details →
                </Link>
              </div>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.planEconomics}>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                    <XAxis dataKey="name" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} />
                    <YAxis tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} />
                    <Tooltip contentStyle={chartTooltip} />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    <Bar dataKey="mrrUsd" name="Monthly revenue ($)" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="estCogsUsd" name="Cost of making clips ($)" fill="#F43F5E" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>

            <section className="lg:col-span-5 space-y-3 rounded-lg border border-border bg-card p-5">
              <div>
                <h2 className="font-display text-sm font-semibold">Customer milestones</h2>
                <p className="text-[11px] text-muted-foreground">How many times customers reached each step.</p>
              </div>
              <div className="h-64 w-full">
                {milestones.length === 0 ? (
                  <EmptyState
                    compact
                    icon={BarChart3}
                    className="h-full"
                    title="No milestones yet"
                    description="Steps like turning on channel watching or downloading a clip are counted here as customers use the product."
                  />
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={milestones} layout="vertical">
                      <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                      <XAxis type="number" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} />
                      <YAxis
                        dataKey="label"
                        type="category"
                        width={130}
                        tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }}
                      />
                      <Tooltip contentStyle={chartTooltip} />
                      <Bar dataKey="count" name="Times reached" fill="hsl(var(--primary))" radius={[0, 4, 4, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </section>
          </div>
        </div>
      )}
    </AppShell>
  );
}
