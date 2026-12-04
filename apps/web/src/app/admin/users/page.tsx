'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ChevronRight, SearchX, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { AppShell } from '@/components/layout/AppShell';
import { AdminSubnav } from '@/components/admin/AdminSubnav';
import { accountLabel, roleLabel } from '@/components/admin/admin-labels';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

interface AdminUser {
  id: string;
  email: string;
  name: string;
  systemRole: string;
  status: string;
  emailVerifiedAt?: string | null;
  onboardingCompleted: boolean;
  createdAt: string;
}

const FILTERS = [
  { id: 'ALL', label: 'Everyone' },
  { id: 'ACTIVE', label: 'Can sign in' },
  { id: 'SUSPENDED', label: 'Suspended' },
] as const;

export default function AdminUsersPage() {
  const { token, notify } = useAuth();
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'SUSPENDED'>('ALL');

  const load = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<{ users: AdminUser[] }>('/api/v1/admin/overview', { token });
    if (res.ok && res.json.data) setUsers(res.json.data.users);
    setLoaded(true);
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggleStatus(id: string, current: string) {
    if (!token) return;
    const next = current === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    const res = await apiRequest(`/api/v1/admin/users/${id}/status`, {
      method: 'PATCH',
      token,
      body: { status: next },
    });
    if (res.ok) {
      await load();
      notify(next === 'SUSPENDED' ? 'Suspended. They can no longer sign in.' : 'Reactivated. They can sign in again.', 'success');
    }
  }

  const filtered = users.filter((u) => {
    const matchStatus = statusFilter === 'ALL' || u.status === statusFilter;
    const matchSearch =
      !q.trim() ||
      u.email.toLowerCase().includes(q.toLowerCase()) ||
      u.name.toLowerCase().includes(q.toLowerCase());
    return matchStatus && matchSearch;
  });

  return (
    <AppShell
      title="People"
      subtitle="Everyone with an account. Check whether they confirmed their email, and suspend or reactivate sign-in."
      breadcrumb="Admin / People"
      requireSuperAdmin
    >
      <AdminSubnav />

      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Input
            placeholder="Search by name or email…"
            aria-label="Search people"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="max-w-sm h-9 text-xs"
          />
          <div className="flex gap-1.5" role="group" aria-label="Show">
            {FILTERS.map((f) => (
              <Button
                key={f.id}
                size="sm"
                variant={statusFilter === f.id ? 'default' : 'outline'}
                aria-pressed={statusFilter === f.id}
                onClick={() => setStatusFilter(f.id)}
                className="h-8 text-xs"
              >
                {f.label}
              </Button>
            ))}
          </div>
        </div>

        {!loaded ? (
          <p role="status" className="text-xs text-muted-foreground">Loading people…</p>
        ) : users.length === 0 ? (
          <EmptyState icon={Users} title="No accounts yet" description="People appear here as soon as they sign up." />
        ) : filtered.length === 0 ? (
          <EmptyState
            compact
            icon={SearchX}
            title="Nobody matches"
            description="Try a different name or email, or show everyone."
            action={{ label: 'Show everyone', onClick: () => { setQ(''); setStatusFilter('ALL'); } }}
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border">
                <tr className="font-mono text-[11px] font-normal text-muted-foreground">
                  <th className="p-3.5 font-normal">Person</th>
                  <th className="p-3.5 font-normal">Account type</th>
                  <th className="p-3.5 font-normal">Setup</th>
                  <th className="p-3.5 font-normal">Sign-in</th>
                  <th className="p-3.5 text-right font-normal"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filtered.map((u) => {
                  const account = accountLabel(u.status);
                  return (
                    <tr key={u.id} className="align-top">
                      <td className="p-3.5">
                        <div className="font-medium">{u.name}</div>
                        <div className="text-muted-foreground">{u.email}</div>
                      </td>
                      <td className="p-3.5">{roleLabel(u.systemRole)}</td>
                      <td className="p-3.5 text-[11px] text-muted-foreground">
                        {u.emailVerifiedAt ? 'Email confirmed' : 'Email not confirmed'} ·{' '}
                        {u.onboardingCompleted ? 'Finished setup' : 'Still setting up'}
                      </td>
                      <td className="p-3.5">
                        <StatusBadge tone={account.tone} size="sm">{account.label}</StatusBadge>
                      </td>
                      <td className="p-3.5 text-right">
                        {u.systemRole !== 'SUPER_ADMIN' && (u.status === 'ACTIVE' ? (
                          <details className="group inline-block text-left">
                            <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-md py-1 text-[11px] text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
                              <ChevronRight aria-hidden className="h-3 w-3 transition-transform group-open:rotate-90" />
                              Suspend
                            </summary>
                            <div className="mt-2 max-w-[14rem] space-y-2 rounded-md border border-border bg-background p-3">
                              <p className="text-[11px] text-muted-foreground">{u.name} will not be able to sign in until you reactivate them.</p>
                              <Button size="sm" variant="destructive" onClick={() => toggleStatus(u.id, u.status)}>
                                Suspend sign-in
                              </Button>
                            </div>
                          </details>
                        ) : (
                          <Button size="sm" variant="outline" onClick={() => toggleStatus(u.id, u.status)}>
                            Reactivate
                          </Button>
                        ))}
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
