'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Download, Search, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { StatusBadge } from '@/components/ui/status-badge';
import {
  AdminPage, DataBoundary, EmptyState, EmptyValue, Frame, LoadingPanel, Panel, RefreshControl, Section, Segmented, StatStrip, queryString, useAdminData,
  useDebounced,
} from '@/components/admin/console/kit';
import { useAuth } from '@/components/providers/AuthProvider';
import { API_BASE, apiRequest } from '@/lib/saas-types';
import { NOT_APPLICABLE } from '@/components/admin/console/format';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import { Checkbox } from '@/components/ui/checkbox';

interface WaitlistEntry {
  id: string;
  email: string;
  name: string | null;
  role: string | null;
  source: string | null;
  status: 'WAITING' | 'APPROVED';
  approvedAt: string | null;
  createdAt: string;
  country: string | null;
  confirmedAt: string | null;
  /** Friends who joined with this person's invite link and confirmed their email. */
  referrals: number;
  /** Approved and has created an account. */
  registered?: boolean;
}

interface WaitlistData {
  entries: WaitlistEntry[];
  counts: { waiting: number; approved: number; confirmed?: number; fromUs: number };
  waitlistMode: boolean;
}

const FILTERS = [
  { value: 'WAITING', label: 'Waiting' },
  { value: 'CONFIRMED', label: 'Confirmed' },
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
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState(false);

  const q = useDebounced(query.trim(), 250);
  const waitlist = useAdminData<WaitlistData>(`/api/v1/admin/waitlist${queryString({ status: filter, q })}`);
  const data = waitlist.data;
  // Before the figures arrive the cells say so; after a failed load they say there is no figure, not zero.
  const noFigure = <EmptyValue>{waitlist.status === 'loading' ? 'Loading' : NOT_APPLICABLE}</EmptyValue>;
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
    await waitlist.reload();
  }

  async function setWaitlistMode(on: boolean) {
    if (!token) return;
    setSwitching(true);
    const res = await apiRequest<{ waitlistMode: boolean }>('/api/v1/admin/waitlist/mode', { method: 'PUT', token, body: { on } });
    setSwitching(false);
    if (!res.ok || !res.json.data) {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not change sign-up. Try again.', 'error');
      return;
    }
    notify(on ? 'Waitlist on. Only approved people and invited teammates can sign up.' : 'Waitlist off. Anyone can sign up.', 'success');
    await waitlist.reload();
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
    <AdminPage
      title="Waitlist"
      description="People asking to join the beta. Approve them and they get an email with a sign-up link."
      actions={(
        <>
          <RefreshControl updatedAt={waitlist.updatedAt} refreshing={waitlist.refreshing} onRefresh={() => void waitlist.reload()} />
          <Button variant="outline" size="sm" onClick={() => void exportCsv()}>
            <Download className="h-3.5 w-3.5" /> Export CSV
          </Button>
        </>
      )}
    >
      <Section title="Sign-up">
        <div className="flex items-start justify-between gap-4 rounded-md border border-border p-4">
          <div className="min-w-0">
            <p id="waitlist-mode-label" className="text-sm font-medium">Waitlist</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {data?.waitlistMode
                ? 'On: only people you approve here, and teammates someone invited, can create an account. Everyone else joins the list.'
                : 'Off: anyone can create an account. Turn it on to cap sign-ups; people already in keep their accounts.'}
            </p>
          </div>
          <Switch aria-labelledby="waitlist-mode-label" checked={Boolean(data?.waitlistMode)} disabled={!data || switching}
            onCheckedChange={(on) => void setWaitlistMode(on)} />
        </div>
      </Section>

      <Section title="At a glance">
        <StatStrip
          stats={[
            { label: 'Waiting', value: data?.counts.waiting ?? noFigure },
            { label: 'Confirmed', value: data?.counts.confirmed ?? noFigure, sub: 'Waiting, email confirmed: approve these first' },
            { label: 'Approved', value: data?.counts.approved ?? noFigure },
            { label: 'From the US', value: data?.counts.fromUs ?? noFigure, sub: 'Everyone, any status' },
            { label: 'Sign-up is', value: data ? (data.waitlistMode ? 'invite only' : 'open to everyone') : noFigure },
          ]}
        />
      </Section>

      {entries.length > 0 && (
        <Section title="Where sign-ups come from" description="The page each person joined from and their country, for the people listed below.">
          <div className="grid gap-4 lg:grid-cols-2">
            <Breakdown title="By page" rows={tally(entries.map((e) => e.source ?? 'Unknown'))} />
            <Breakdown title="By country" rows={tally(entries.map((e) => e.country ?? 'Unknown'))} />
          </div>
        </Section>
      )}

      <Section title="People" count={data ? entries.length : undefined}>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="Filter by status" value={filter} options={FILTERS.map((f) => ({ value: f.value, label: f.label }))} onChange={setFilter} />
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

        <DataBoundary state={waitlist} loading={<LoadingPanel label="Loading the waitlist" rows={6} />}>
        {() => entries.length === 0 ? (
          <EmptyState
            icon={UserPlus}
            title={query ? 'No one matches that search' : filter === 'WAITING' ? 'No one is waiting' : filter === 'CONFIRMED' ? 'No one waiting has confirmed their email yet' : 'No one here yet'}
            description="When someone joins from the sign-up page, they show up here."
          />
        ) : (
          <Frame className="overflow-x-auto">
            <Table className="min-w-[640px]">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10 px-3 py-2.5">
                    <Checkbox
                      aria-label="Select everyone shown"
                      checked={allChecked}
                      onChange={() => setSelected(allChecked ? new Set() : new Set(entries.map((e) => e.id)))}
                    />
                  </TableHead>
                  <TableHead className="px-3 py-2.5">Email</TableHead>
                  <TableHead className="px-3 py-2.5">Name</TableHead>
                  <TableHead className="px-3 py-2.5">Type</TableHead>
                  <TableHead className="px-3 py-2.5">Page</TableHead>
                  <TableHead className="px-3 py-2.5">Country</TableHead>
                  <TableHead className="px-3 py-2.5 text-right">Friends</TableHead>
                  <TableHead className="px-3 py-2.5">Joined</TableHead>
                  <TableHead className="px-3 py-2.5">Status</TableHead>
                  <TableHead className="px-3 py-2.5"><span className="sr-only">Actions</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.map((e) => (
                  <TableRow key={e.id} className={selected.has(e.id) ? 'bg-primary/5' : undefined}>
                    <TableCell className="px-3 py-2.5">
                      <Checkbox aria-label={`Select ${e.email}`} checked={selected.has(e.id)} onChange={() => toggle(e.id)} />
                    </TableCell>
                    <TableCell className="max-w-[240px] truncate px-3 py-2.5 font-medium">{e.email}</TableCell>
                    <TableCell className="px-3 py-2.5 text-muted-foreground">{e.name ?? <EmptyValue />}</TableCell>
                    <TableCell className="px-3 py-2.5 text-muted-foreground">{e.role ? ROLE_LABELS[e.role] ?? e.role : <EmptyValue />}</TableCell>
                    <TableCell className="max-w-[180px] truncate px-3 py-2.5 font-mono text-xs text-muted-foreground" title={e.source ?? undefined}>{e.source ?? <EmptyValue />}</TableCell>
                    <TableCell className="px-3 py-2.5 font-mono text-xs text-muted-foreground">{e.country ?? <EmptyValue />}</TableCell>
                    <TableCell className="px-3 py-2.5 text-right font-mono text-xs tabular-nums text-muted-foreground">{e.referrals || <EmptyValue />}</TableCell>
                    <TableCell className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">{new Date(e.createdAt).toLocaleDateString()}</TableCell>
                    <TableCell className="px-3 py-2.5">
                      <StatusBadge status={e.status} tone={e.status === 'APPROVED' ? 'success' : 'neutral'} size="sm">
                        {e.status === 'APPROVED' ? (e.registered ? 'Signed up' : 'Approved') : e.confirmedAt ? 'Confirmed' : 'Waiting'}
                      </StatusBadge>
                    </TableCell>
                    <TableCell className="px-3 py-2.5 text-right">
                      {e.status === 'WAITING' ? (
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => void setStatus([e.id], 'APPROVED')}>Approve</Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Frame>
        )}
        </DataBoundary>
      </Section>
    </AdminPage>
  );
}

/** Counts per value, largest first; the top eight, then the rest together. */
function tally(values: string[]): { label: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  const sorted = [...counts].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
  if (sorted.length <= 9) return sorted;
  const rest = sorted.slice(8).reduce((sum, row) => sum + row.count, 0);
  return [...sorted.slice(0, 8), { label: 'Everything else', count: rest }];
}

function Breakdown({ title, rows }: { title: string; rows: { label: string; count: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <Panel title={title} as="h3" count={rows.length}>
      <ul className="divide-y divide-border">
        {rows.map((row) => (
          <li key={row.label} className="flex items-center gap-3 px-5 py-2 text-sm">
            <span className="min-w-0 flex-1 truncate font-mono text-xs" title={row.label}>{row.label}</span>
            <span aria-hidden className="h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-muted">
              <span className="block h-full bg-foreground/60" style={{ width: `${(row.count / max) * 100}%` }} />
            </span>
            <span className="w-8 shrink-0 text-right font-mono text-xs tabular-nums">{row.count}</span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
