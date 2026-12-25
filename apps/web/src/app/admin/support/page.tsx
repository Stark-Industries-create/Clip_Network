'use client';

import React, { useState } from 'react';
import { Inbox } from 'lucide-react';
import { StatusBadge } from '@/components/ui/status-badge';
import {
  AdminPage, DataBoundary, EmptyState, Frame, LoadingPanel, RefreshControl, Section, StatStrip, toStats, useAdminData,
} from '@/components/admin/console/kit';
import { ClipRemovalPanel } from '@/components/admin/console/ClipRemovalPanel';
import { formatNumber, timeAgo } from '@/components/admin/console/format';
import { SplitBar } from '@/components/ui/viz';
import { planLabel, priorityLabel, ticketStatusLabel } from '@/components/admin/admin-labels';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

interface AdminTicket {
  id: string;
  subject: string;
  message: string;
  priority: string;
  status: string;
  createdAt: string;
  workspace?: { name: string; planTier: string };
  user?: { name: string; email: string };
}

const STEPS = ['OPEN', 'IN_PROGRESS', 'RESOLVED'] as const;
type Step = (typeof STEPS)[number];

export default function AdminSupportPage() {
  const { token, notify } = useAuth();
  const state = useAdminData<AdminTicket[]>('/api/v1/admin/support');
  // The status a person just chose, shown before the server answers so the row moves at once. It is dropped
  // after the reload (the server then says the same) or on failure (the row goes back to what it was).
  const [chosen, setChosen] = useState<Record<string, Step>>({});
  const [saving, setSaving] = useState<Record<string, Step>>({});

  async function setStatus(ticketId: string, status: Step) {
    if (!token || saving[ticketId]) return;
    setChosen((prev) => ({ ...prev, [ticketId]: status }));
    setSaving((prev) => ({ ...prev, [ticketId]: status }));
    const res = await apiRequest(`/api/v1/admin/support/${ticketId}`, {
      method: 'PATCH',
      token,
      body: { status },
    });
    if (res.ok) {
      await state.reload();
      notify(`Ticket marked "${ticketStatusLabel(status).label}".`, 'success');
    } else {
      notify(typeof res.json.error === 'string' && res.json.error ? res.json.error : 'Could not update the ticket. Try again.', 'error');
    }
    const without = (prev: Record<string, Step>) => {
      const next = { ...prev };
      delete next[ticketId];
      return next;
    };
    setChosen(without);
    setSaving(without);
  }

  return (
    <AdminPage
      title="Support"
      description="Requests customers sent from any workspace. Mark each one as you work on it."
      actions={<RefreshControl updatedAt={state.updatedAt} refreshing={state.refreshing} onRefresh={() => void state.reload()} />}
    >
      <DataBoundary
        state={state}
        loading={(
          <>
            <Section title="Needs a reply"><LoadingPanel label="Loading tickets" /></Section>
            <Section title="Resolved"><LoadingPanel rows={3} /></Section>
          </>
        )}
      >
      {(tickets) => {
        if (tickets.length === 0) {
          return (
            <EmptyState
              icon={Inbox}
              title="No support requests yet"
              description="When a customer asks for help from inside the app, their message lands here."
            />
          );
        }
        const shown = tickets.map((t) => (chosen[t.id] ? { ...t, status: chosen[t.id] } : t));
        // Open and in-progress requests first; resolved ones below, for reference.
        const open = shown.filter((t) => t.status !== 'RESOLVED');
        const resolved = shown.filter((t) => t.status === 'RESOLVED');
        const renderTicket = (t: AdminTicket) => {
          const priority = priorityLabel(t.priority);
          const status = ticketStatusLabel(t.status);
          return (
          <article key={t.id} className="space-y-2.5 p-5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <h3 className="font-display text-sm font-semibold">{t.subject}</h3>
                <div className="text-xs text-muted-foreground">
                  {t.user?.name} ({t.user?.email}) · {t.workspace?.name}
                  {t.workspace?.planTier ? ` · ${planLabel(t.workspace.planTier)} plan` : ''}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {t.priority !== 'NORMAL' && <StatusBadge tone={priority.tone} size="sm">{priority.label}</StatusBadge>}
                <StatusBadge tone={status.tone} size="sm">{status.label}</StatusBadge>
              </div>
            </div>
            <p className="leading-relaxed text-muted-foreground">{t.message}</p>
            <ToggleGroup className="gap-2 pt-1" aria-label={`Status of "${t.subject}"`} value={t.status}
              onValueChange={(st) => { if (st !== t.status) void setStatus(t.id, st as (typeof STEPS)[number]); }}>
              {STEPS.map((st) => (
                <ToggleGroupItem key={st} value={st} className="h-9 text-xs"
                  pending={saving[t.id] === st} disabled={Boolean(saving[t.id])}>
                  {ticketStatusLabel(st).label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </article>
          );
        };
        const waiting = open.filter((t) => t.status === 'OPEN');
        const urgent = open.filter((t) => t.priority === 'HIGH').length;
        const oldest = waiting.reduce<string | null>((min, t) => (!min || t.createdAt < min ? t.createdAt : min), null);
        return (
          <>
            <Section title="At a glance" description={tickets.length >= 100 ? `The latest ${formatNumber(tickets.length)} requests.` : undefined}>
              <div className="space-y-4">
                <StatStrip
                  stats={toStats([
                    { label: ticketStatusLabel('OPEN').label, value: formatNumber(waiting.length), tone: waiting.length ? 'warning' : 'default', note: oldest ? `oldest sent ${timeAgo(oldest)}` : 'nothing waiting' },
                    { label: ticketStatusLabel('IN_PROGRESS').label, value: formatNumber(open.length - waiting.length) },
                    { label: 'Urgent and open', value: formatNumber(urgent), tone: urgent ? 'danger' : 'default' },
                    { label: 'Resolved', value: formatNumber(resolved.length) },
                  ])}
                />
                <Frame className="p-4">
                  <SplitBar
                    label="Requests by status"
                    parts={[
                      { key: 'OPEN', label: ticketStatusLabel('OPEN').label, value: waiting.length, tone: 'warning' },
                      { key: 'IN_PROGRESS', label: ticketStatusLabel('IN_PROGRESS').label, value: open.length - waiting.length, tone: 'strong' },
                      { key: 'RESOLVED', label: ticketStatusLabel('RESOLVED').label, value: resolved.length, tone: 'success' },
                    ]}
                  />
                </Frame>
              </div>
            </Section>

            <Section title="Needs a reply" count={open.length}>
              {open.length ? (
                <Frame className="divide-y divide-border">{open.map(renderTicket)}</Frame>
              ) : (
                <p className="text-sm text-muted-foreground">Every request has been resolved.</p>
              )}
            </Section>
            {resolved.length > 0 && (
              <Section title="Resolved" count={resolved.length}>
                <Frame className="divide-y divide-border">{resolved.map(renderTicket)}</Frame>
              </Section>
            )}
          </>
        );
      }}
      </DataBoundary>
      {state.status !== 'forbidden' && <ClipRemovalPanel />}
    </AdminPage>
  );
}
