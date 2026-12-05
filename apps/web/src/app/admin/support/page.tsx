'use client';

import React from 'react';
import { Inbox } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { AdminPage, DataBoundary, EmptyState, LoadingPanel, RefreshControl, useAdminData } from '@/components/admin/console/kit';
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

export default function AdminSupportPage() {
  const { token, notify } = useAuth();
  const state = useAdminData<AdminTicket[]>('/api/v1/admin/support');

  async function setStatus(ticketId: string, status: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED') {
    if (!token) return;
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
  }

  return (
    <AdminPage
      title="Support"
      description="Requests customers sent from any workspace. Mark each one as you work on it."
      actions={<RefreshControl updatedAt={state.updatedAt} refreshing={state.refreshing} onRefresh={() => void state.reload()} />}
    >
      <DataBoundary state={state} loading={<LoadingPanel label="Loading tickets" />}>
      {(tickets) => tickets.length === 0 ? (
        <EmptyState
          icon={Inbox}
          title="No support requests yet"
          description="When a customer asks for help from inside the app, their message lands here."
        />
      ) : (
        <div className="divide-y divide-border rounded-md border border-border bg-card">
          {tickets.map((t) => {
            const priority = priorityLabel(t.priority);
            const status = ticketStatusLabel(t.status);
            return (
              <article key={t.id} className="space-y-2.5 p-5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <h2 className="font-display text-sm font-semibold">{t.subject}</h2>
                    <div className="text-[11px] text-muted-foreground">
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
                      variant={t.status === st ? 'default' : 'outline'}
                      aria-pressed={t.status === st}
                      className="h-7 text-[11px]"
                      onClick={() => setStatus(t.id, st)}
                    >
                      {ticketStatusLabel(st).label}
                    </Button>
                  ))}
                </div>
              </article>
            );
          })}
        </div>
      )}
      </DataBoundary>
    </AdminPage>
  );
}
