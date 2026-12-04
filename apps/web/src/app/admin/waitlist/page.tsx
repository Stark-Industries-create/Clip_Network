'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, Search, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { AppShell } from '@/components/layout/AppShell';
import { AdminSubnav } from '@/components/admin/AdminSubnav';
import { useAuth } from '@/components/providers/AuthProvider';
import { API_BASE, apiRequest } from '@/lib/saas-types';

interface WaitlistEntry {
  id: string;
  email: string;
  name: string | null;
  role: string | null;
  source: string | null;
  status: 'WAITING' | 'APPROVED';
  approvedAt: string | null;
  createdAt: string;
}

interface WaitlistData {
  entries: WaitlistEntry[];
  counts: { waiting: number; approved: number };
  waitlistMode: boolean;
}

const FILTERS = [
  { value: 'WAITING', label: 'Waiting' },
  { value: 'APPROVED', label: 'Approved' },
  { value: '', label: 'Everyone' },
] as const;

const ROLE_LABELS: Record<string, string> = { CREATOR: 'Creator', AGENCY: 'Agency', BRAND: 'Brand', OTHER: 'Other' };

/**
 * Private-beta waitlist: who asked to get in, approve them (each gets an email with a sign-up link), and
 * export the list as CSV.
 */
export default function AdminWaitlistPage() {
  const { token, notify } = useAuth();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['value']>('WAITING');
  const [query, setQuery] = useState('');
  const [data, setData] = useState<WaitlistData | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    const params = new URLSearchParams();
    if (filter) params.set('status', filter);
    if (query.trim()) params.set('q', query.trim());
    const res = await apiRequest<WaitlistData>(`/api/v1/admin/waitlist?${params}`, { token });
    if (res.ok && res.json.data) { setData(res.json.data); setFailed(false); } else setFailed(true);
  }, [token, filter, query]);

  useEffect(() => {
    const t = setTimeout(() => void load(), query ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, query]);
  useEffect(() => setSelected(new Set()), [filter]);

  const entries = useMemo(() => data?.entries ?? [], [data]);
  const allChecked = entries.length > 0 && entries.every((e) => selected.has(e.id));

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function setStatus(ids: string[], status: 'WAITING' | 'APPROVED') {
    if (!token || ids.length === 0) return;
    setBusy(true);
    const res = await apiRequest<{ changed: number; emailed: number }>('/api/v1/admin/waitlist', { method: 'PATCH', token, body: { ids, status } });
    setBusy(false);
    if (!res.ok || !res.json.data) {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not update the waitlist. Try again.', 'error');
      return;
    }
    const { changed, emailed } = res.json.data;
    notify(
      status === 'APPROVED'
        ? `${changed} approved. ${emailed === changed ? 'Each got an invite email.' : `${emailed} invite email${emailed === 1 ? '' : 's'} sent; set up email in Connected services to send the rest.`}`
        : `${changed} moved back to waiting.`,
      'success',
    );
    setSelected(new Set());
    await load();
  }

  async function exportCsv() {
    const res = await fetch(`${API_BASE}/api/v1/admin/waitlist/export`, { credentials: 'include' }).catch(() => null);
    if (!res?.ok) { notify('Could not export the list. Try again.', 'error'); return; }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = `waitlist-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <AppShell
      title="Waitlist"
      subtitle="People asking to join the beta. Approve them and they get an email with a sign-up link."
      breadcrumb="Admin / Waitlist"
      requireSuperAdmin
    >
      <AdminSubnav />

      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="rounded-md border border-border bg-card px-3 py-1.5">
            <span className="font-semibold tabular-nums">{data?.counts.waiting ?? '–'}</span> <span className="text-muted-foreground">waiting</span>
          </span>
          <span className="rounded-md border border-border bg-card px-3 py-1.5">
            <span className="font-semibold tabular-nums">{data?.counts.approved ?? '–'}</span> <span className="text-muted-foreground">approved</span>
          </span>
          {data && (
            <span className={`rounded-md px-3 py-1.5 ${data.waitlistMode ? 'bg-primary/10 text-foreground' : 'bg-muted text-muted-foreground'}`}>
              Sign-up is {data.waitlistMode ? 'invite only (WAITLIST_MODE=on)' : 'open to everyone'}
            </span>
          )}
          <Button variant="outline" size="sm" className="ml-auto" onClick={() => void exportCsv()}>
            <Download className="h-3.5 w-3.5" /> Export CSV
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label="Filter by status" className="flex gap-1 rounded-md border border-border bg-card p-0.5">
            {FILTERS.map((f) => (
              <button
                key={f.label}
                role="tab"
                aria-selected={filter === f.value}
                onClick={() => setFilter(f.value)}
                className={`rounded px-3 py-1 text-xs font-medium transition-colors ${filter === f.value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input aria-label="Search by email" placeholder="Search email" value={query} onChange={(e) => setQuery(e.target.value)} className="h-8 pl-8 text-xs" />
          </div>
          {selected.size > 0 && (
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">{selected.size} selected</span>
              <Button size="sm" disabled={busy} onClick={() => void setStatus([...selected], 'APPROVED')}>Approve</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void setStatus([...selected], 'WAITING')}>Move to waiting</Button>
            </div>
          )}
        </div>

        {failed && !data ? (
          <p role="alert" className="text-xs text-destructive">Could not load the waitlist. Reload the page to try again.</p>
        ) : !data ? (
          <p role="status" className="text-xs text-muted-foreground">Loading the waitlist…</p>
        ) : entries.length === 0 ? (
          <EmptyState
            icon={UserPlus}
            title={query ? 'No one matches that search' : filter === 'WAITING' ? 'No one is waiting' : 'No one here yet'}
            description="When someone joins from the sign-up page, they show up here."
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead className="border-b border-border text-[11px] text-muted-foreground">
                <tr>
                  <th className="w-10 px-3 py-2.5">
                    <input
                      type="checkbox"
                      aria-label="Select everyone shown"
                      checked={allChecked}
                      onChange={() => setSelected(allChecked ? new Set() : new Set(entries.map((e) => e.id)))}
                    />
                  </th>
                  <th className="px-3 py-2.5 font-medium">Email</th>
                  <th className="px-3 py-2.5 font-medium">Name</th>
                  <th className="px-3 py-2.5 font-medium">Type</th>
                  <th className="px-3 py-2.5 font-medium">Joined</th>
                  <th className="px-3 py-2.5 font-medium">Status</th>
                  <th className="px-3 py-2.5"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {entries.map((e) => (
                  <tr key={e.id} className={selected.has(e.id) ? 'bg-primary/5' : undefined}>
                    <td className="px-3 py-2.5">
                      <input type="checkbox" aria-label={`Select ${e.email}`} checked={selected.has(e.id)} onChange={() => toggle(e.id)} />
                    </td>
                    <td className="max-w-[240px] truncate px-3 py-2.5 font-medium">{e.email}</td>
                    <td className="px-3 py-2.5 text-muted-foreground">{e.name ?? '—'}</td>
                    <td className="px-3 py-2.5 text-muted-foreground">{e.role ? ROLE_LABELS[e.role] ?? e.role : '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">{new Date(e.createdAt).toLocaleDateString()}</td>
                    <td className="px-3 py-2.5">
                      <StatusBadge status={e.status} tone={e.status === 'APPROVED' ? 'success' : 'neutral'} size="sm">
                        {e.status === 'APPROVED' ? 'Approved' : 'Waiting'}
                      </StatusBadge>
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      {e.status === 'WAITING' ? (
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => void setStatus([e.id], 'APPROVED')}>Approve</Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </AppShell>
  );
}
