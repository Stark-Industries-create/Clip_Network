'use client';

import React, { useState } from 'react';
import { Inbox, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import {
  AdminPage, DataBoundary, EmptyState, Frame, LoadingPanel, RefreshControl, Section, useAdminData,
} from '@/components/admin/console/kit';
import { planLabel, priorityLabel, ticketStatusLabel } from '@/components/admin/admin-labels';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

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
            <div className="flex flex-wrap gap-2 pt-1" role="group" aria-label={`Status of "${t.subject}"`}>
              {STEPS.map((st) => (
                <Button
                  key={st}
                  size="sm"
                  variant={t.status === st ? 'selected' : 'outline'}
                  aria-pressed={t.status === st}
                  aria-busy={saving[t.id] === st || undefined}
                  disabled={Boolean(saving[t.id])}
                  className="h-9 text-xs"
                  onClick={() => void setStatus(t.id, st)}
                >
                  {saving[t.id] === st && <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}
                  {ticketStatusLabel(st).label}
                </Button>
              ))}
            </div>
          </article>
          );
        };
        return (
          <>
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
    </AdminPage>
  );
}
