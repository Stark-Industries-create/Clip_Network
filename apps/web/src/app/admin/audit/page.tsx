'use client';

import React, { useState } from 'react';
import { History, SearchX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import {
  AdminPage, BarList, DataBoundary, DataTable, DetailDrawer, DrawerSection, EmptyState, EmptyValue, FactList, Frame, LoadingPanel,
  Panel, RefreshControl, Section, SearchBox, Segmented, SelectFilter, Td, Th, Toolbar, queryString, useAdminData, useDebounced,
} from '@/components/admin/console/kit';
import { formatDateTime, formatNumber, timeAgo } from '@/components/admin/console/format';
import { roleLabel } from '@/components/admin/admin-labels';
import { apiRequest } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { Checkbox } from '@/components/ui/checkbox';

// Shapes from GET /api/v1/admin/console/audit (apps/api/src/admin-console-routes.ts).
interface AuditItem {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  details: Record<string, unknown>;
  workspace: { id: string; name: string } | null;
  actor: { id: string; name: string; email: string | null; systemRole: string } | null;
  createdAt: string;
}
interface AuditData {
  items: AuditItem[];
  nextCursor: string | null;
  actions: Array<{ action: string; count: number }>;
  entityTypes: Array<{ entityType: string; count: number }>;
}

type Period = 'all' | '1' | '7' | '30' | '90';
const PERIODS: Array<{ value: Period; label: string }> = [
  { value: '1', label: '24 h' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: 'all', label: 'All' },
];

const PAGE_SIZE = 50;

/** "ADMIN_USER_SIGNED_OUT" to "Admin user signed out"; "WorkspaceMember" or "planTier" to "Workspace member", "Plan tier". */
function plain(value: string) {
  if (!value) return '';
  if (/^[A-Z0-9_]+$/.test(value)) return humanize(value);
  if (/^[a-z0-9_]+$/.test(value)) return humanize(value.toUpperCase());
  const spaced = value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function shortRef(id: string) {
  return id.length > 10 ? id.slice(0, 8) : id;
}

/** A detail value as text: nested objects and lists are written out in full. */
function detailText(value: unknown): React.ReactNode {
  if (value === null || value === undefined || value === '') return <EmptyValue />;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return <span className="font-mono text-[13px]">{formatNumber(value)}</span>;
  if (typeof value === 'string') return value;
  try {
    return <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-5">{JSON.stringify(value, null, 2)}</pre>;
  } catch {
    return String(value);
  }
}

function Who({ actor }: { actor: AuditItem['actor'] }) {
  if (!actor) return <span className="text-muted-foreground">System</span>;
  return (
    <div className="min-w-0">
      <div className="truncate">{actor.name}</div>
      {actor.email && <div className="truncate font-mono text-xs text-muted-foreground">{actor.email}</div>}
    </div>
  );
}

export default function AdminAuditPage() {
  const { token, notify } = useAuth();
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim(), 300);
  const [action, setAction] = useState('');
  const [entityType, setEntityType] = useState('');
  const [period, setPeriod] = useState<Period>('30');
  const [adminOnly, setAdminOnly] = useState(false);
  const [selected, setSelected] = useState<AuditItem | null>(null);
  const [more, setMore] = useState<{ key: string; items: AuditItem[]; nextCursor: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const params = {
    q, action, entityType,
    actor: adminOnly ? 'admin' : null,
    days: period === 'all' ? null : period,
    take: PAGE_SIZE,
  };
  const path = `/api/v1/admin/console/audit${queryString(params)}`;
  const state = useAdminData<AuditData>(path);
  // Extra pages belong to one filter set and one load; a new filter or a refresh starts again from the top.
  const key = `${path}|${state.updatedAt ?? ''}`;
  const extra = more && more.key === key ? more : null;
  const filtered = Boolean(q || action || entityType || adminOnly || period !== 'all');

  async function loadMore(cursor: string) {
    if (!token || loadingMore) return;
    setLoadingMore(true);
    const res = await apiRequest<AuditData>(`/api/v1/admin/console/audit${queryString({ ...params, cursor })}`, { token });
    setLoadingMore(false);
    if (!res.ok || !res.json.data) {
      notify(typeof res.json.error === 'string' && res.json.error ? res.json.error : 'Could not load more entries. Try again.', 'error');
      return;
    }
    const page = res.json.data;
    setMore({ key, items: [...(extra?.items ?? []), ...page.items], nextCursor: page.nextCursor });
  }

  function clearFilters() {
    setSearch('');
    setAction('');
    setEntityType('');
    setAdminOnly(false);
    setPeriod('all');
  }

  const actionOptions = [
    { value: '', label: 'All actions' },
    ...(state.data?.actions ?? []).map((row) => ({ value: row.action, label: `${plain(row.action)} (${formatNumber(row.count)})` })),
  ];
  const typeOptions = [
    { value: '', label: 'All records' },
    ...(state.data?.entityTypes ?? []).map((row) => ({ value: row.entityType, label: `${plain(row.entityType)} (${formatNumber(row.count)})` })),
  ];

  const shownCount = state.data ? state.data.items.length + (extra?.items.length ?? 0) : 0;
  const moreAvailable = state.data ? Boolean(extra ? extra.nextCursor : state.data.nextCursor) : false;

  return (
    <AdminPage
      title="Audit log"
      description="Every important change, newest first: who did it, to what, and in which workspace. Entries cannot be edited or removed."
      actions={<RefreshControl updatedAt={state.updatedAt} refreshing={state.refreshing} onRefresh={() => void state.reload()} />}
    >
      {state.data && (state.data.actions.length > 1 || state.data.entityTypes.length > 1) && (
        <Section title="Most common" description="Across the whole log, not only the filters below. Choose one to filter by it.">
          <div className="grid gap-6 lg:grid-cols-2">
            <Panel as="h3" title="Actions" meta={`Top ${Math.min(8, state.data.actions.length)} of ${formatNumber(state.data.actions.length)}`}>
              <BarList
                label="Most common actions"
                rows={[...state.data.actions].sort((a, b) => b.count - a.count).slice(0, 8).map((row) => ({ key: row.action, label: plain(row.action), value: row.count }))}
                selected={action}
                onSelect={(key) => setAction(action === key ? '' : key)}
              />
            </Panel>
            <Panel as="h3" title="Records" meta={`Top ${Math.min(8, state.data.entityTypes.length)} of ${formatNumber(state.data.entityTypes.length)}`}>
              <BarList
                label="Most changed records"
                rows={[...state.data.entityTypes].sort((a, b) => b.count - a.count).slice(0, 8).map((row) => ({ key: row.entityType, label: plain(row.entityType), value: row.count }))}
                selected={entityType}
                onSelect={(key) => setEntityType(entityType === key ? '' : key)}
              />
            </Panel>
          </div>
        </Section>
      )}

      <Section
        title="Entries"
        count={shownCount ? `${formatNumber(shownCount)} shown${moreAvailable ? ', more available' : ''}` : undefined}
      >
      <Toolbar>
        <SearchBox value={search} onChange={setSearch} placeholder="Reference ID or text" label="Search the audit log" />
        <SelectFilter label="Action" value={action} options={actionOptions} onChange={setAction} />
        <SelectFilter label="Record" value={entityType} options={typeOptions} onChange={setEntityType} />
        <Segmented label="Period" value={period} options={PERIODS} onChange={setPeriod} />
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={adminOnly} onChange={(e) => setAdminOnly(e.target.checked)} />
          Admin actions only
        </label>
      </Toolbar>

      <DataBoundary state={state} loading={<LoadingPanel label="Loading the audit log" rows={8} />}>
        {(data) => {
          const rows = [...data.items, ...(extra?.items ?? [])];
          const nextCursor = extra ? extra.nextCursor : data.nextCursor;
          if (rows.length === 0) {
            return filtered ? (
              <EmptyState
                icon={SearchX}
                title="Nothing matches"
                description="No entry matches this search and these filters. Try a wider period or clear the filters."
                action={{ label: 'Clear filters', onClick: clearFilters }}
              />
            ) : (
              <EmptyState
                icon={History}
                title="Nothing recorded yet"
                description="Sign-ups, plan changes, admin actions and other important changes are recorded here as they happen."
              />
            );
          }
          return (
            <Frame>
              <DataTable label="Audit log entries">
                <thead>
                  <tr>
                    <Th>When</Th>
                    <Th>What happened</Th>
                    <Th>Who</Th>
                    <Th>Workspace</Th>
                    <Th>Record</Th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((row) => (
                    <tr key={row.id} onClick={() => setSelected(row)} className="cursor-pointer hover:bg-secondary/40">
                      <Td className="whitespace-nowrap font-mono text-xs text-muted-foreground">
                        <span title={timeAgo(row.createdAt)}>{formatDateTime(row.createdAt)}</span>
                      </Td>
                      <Td>
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setSelected(row); }}
                          className="text-left font-medium outline-none hover:underline focus-visible:rounded focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {plain(row.action)}
                        </button>
                      </Td>
                      <Td className="max-w-[14rem]"><Who actor={row.actor} /></Td>
                      <Td className="text-muted-foreground">{row.workspace?.name ?? 'Whole platform'}</Td>
                      <Td className="whitespace-nowrap text-muted-foreground">
                        {plain(row.entityType)}{' '}
                        <span className="font-mono text-xs" title={`Reference ID: ${row.entityId}`}>· {shortRef(row.entityId)}</span>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
              {nextCursor && (
                <div className="flex justify-center border-t border-border px-4 py-3">
                  <Button variant="outline" size="sm" disabled={loadingMore} onClick={() => void loadMore(nextCursor)}>
                    {loadingMore ? 'Loading…' : 'Load more'}
                  </Button>
                </div>
              )}
            </Frame>
          );
        }}
      </DataBoundary>
      </Section>

      <DetailDrawer
        open={selected !== null}
        onClose={() => setSelected(null)}
        title={selected ? plain(selected.action) : ''}
        subtitle={selected ? <span className="font-mono">{formatDateTime(selected.createdAt)} · {timeAgo(selected.createdAt)}</span> : undefined}
      >
        {selected && (
          <>
            <DrawerSection title="Entry">
              <FactList
                items={[
                  { label: 'What happened', value: plain(selected.action) },
                  { label: 'Who', value: selected.actor ? `${selected.actor.name}${selected.actor.email ? ` (${selected.actor.email})` : ''} · ${roleLabel(selected.actor.systemRole)}` : 'System' },
                  { label: 'Workspace', value: selected.workspace?.name ?? 'Whole platform' },
                  { label: 'Record type', value: plain(selected.entityType) },
                  { label: 'Reference ID', value: <span className="font-mono text-[12px]">{selected.entityId}</span> },
                  { label: 'Entry ID', value: <span className="font-mono text-[12px]">{selected.id}</span> },
                  { label: 'Recorded', value: new Date(selected.createdAt).toLocaleString('en-GB') },
                ]}
              />
            </DrawerSection>
            <DrawerSection title="Details">
              {Object.keys(selected.details ?? {}).length === 0 ? (
                <p className="text-sm text-muted-foreground">No extra details were recorded.</p>
              ) : (
                <FactList items={Object.entries(selected.details).map(([k, v]) => ({ label: plain(k), value: detailText(v) }))} />
              )}
            </DrawerSection>
          </>
        )}
      </DetailDrawer>
    </AdminPage>
  );
}
