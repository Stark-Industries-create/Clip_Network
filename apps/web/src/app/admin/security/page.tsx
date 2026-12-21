'use client';

import React, { useState } from 'react';
import { ChevronRight, History, KeyRound, MonitorSmartphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/status-badge';
import {
  AdminPage, CHART, DailyBars, DataBoundary, EmptyState, Frame, LoadingPanel, Panel, RefreshControl, Section, StatStrip, toStats, useAdminData,
} from '@/components/admin/console/kit';
import { formatNumber } from '@/components/admin/console/format';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';

interface SecurityPayload {
  auditLogs: Array<{
    id: string;
    action: string;
    entityType: string;
    entityId: string;
    createdAt: string;
    workspace?: { name: string } | null;
  }>;
  sessions: Array<{
    id: string;
    ipAddress?: string | null;
    expiresAt: string;
    createdAt: string;
    user: { email: string; name: string; systemRole: string };
  }>;
  apiKeys: Array<{
    id: string;
    name: string;
    keyPrefix: string;
    lastUsedAt?: string | null;
    revokedAt?: string | null;
    workspace?: { name: string };
    user?: { email: string };
  }>;
  /** True totals; the lists above are capped. Missing from an API older than this page. */
  summary?: {
    signedIn: number;
    adminsSignedIn: number;
    keysInUse: number;
    keysTurnedOff: number;
    keysUsedLast30Days: number;
    activityByDay: Array<{ start: string; count: number }>;
    activityCapped: boolean;
  };
}

/** "WorkspaceMember" -> "Workspace member", "USER_REGISTERED" -> "User registered". */
function plain(value: string) {
  if (/^[A-Z0-9_]+$/.test(value)) return humanize(value);
  const spaced = value.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export default function AdminSecurityPage() {
  const { token, notify } = useAuth();
  const state = useAdminData<SecurityPayload>('/api/v1/admin/security');
  const [auditFilter, setAuditFilter] = useState('');

  async function revokeSession(sessionId: string) {
    if (!token) return;
    const res = await apiRequest(`/api/v1/admin/sessions/${sessionId}/revoke`, {
      method: 'POST',
      token,
    });
    if (res.ok) {
      await state.reload();
      notify('Signed out on that device.', 'success');
    } else {
      notify(typeof res.json.error === 'string' && res.json.error ? res.json.error : 'Could not sign out that device. Try again.', 'error');
    }
  }

  const needle = auditFilter.trim().toLowerCase();
  const filteredLogs = (state.data?.auditLogs ?? []).filter(
    (l) => !needle || l.action.toLowerCase().includes(needle) || plain(l.action).toLowerCase().includes(needle),
  );

  return (
    <AdminPage
      title="Security & activity"
      description="Who is signed in right now, the access keys customers created, and a record of every important change."
      actions={<RefreshControl updatedAt={state.updatedAt} refreshing={state.refreshing} onRefresh={() => void state.reload()} />}
    >
      <DataBoundary
        state={state}
        loading={(
          <>
            <Section title="Signed in right now"><LoadingPanel label="Loading security and activity" rows={3} /></Section>
            <Section title="Activity record"><LoadingPanel rows={8} /></Section>
            <Section title="Customer access keys"><LoadingPanel rows={3} /></Section>
          </>
        )}
      >
      {(data) => {
        const summary = data.summary;
        const activityTotal = summary ? summary.activityByDay.reduce((sum, d) => sum + d.count, 0) : 0;
        return (
        <>
          {summary && (
            <Section title="At a glance">
              <StatStrip
                stats={toStats([
                  {
                    label: 'Signed in',
                    value: formatNumber(summary.signedIn),
                    note: summary.adminsSignedIn ? `${formatNumber(summary.adminsSignedIn)} of them company admins` : 'no company admins',
                  },
                  { label: 'Activity, 14 days', value: `${formatNumber(activityTotal)}${summary.activityCapped ? '+' : ''}`, note: 'recorded changes' },
                  { label: 'Access keys in use', value: formatNumber(summary.keysInUse), note: `${formatNumber(summary.keysUsedLast30Days)} used in the last 30 days` },
                  { label: 'Keys turned off', value: formatNumber(summary.keysTurnedOff) },
                ])}
              />
              <Panel as="h3" title="Activity per day" meta="Last 14 days, UTC">
                <DailyBars
                  points={summary.activityByDay}
                  unit={['change', 'changes']}
                  color={CHART.ink}
                  label={`Recorded changes per day over the last 14 days: ${formatNumber(activityTotal)} in all, most on one day ${formatNumber(Math.max(0, ...summary.activityByDay.map((d) => d.count)))}.`}
                />
              </Panel>
            </Section>
          )}

          <Section title="Signed in right now" count={summary && summary.signedIn > data.sessions.length ? `newest ${data.sessions.length} of ${formatNumber(summary.signedIn)}` : data.sessions.length}>
            <Frame>
              {data.sessions.length === 0 ? (
                <EmptyState compact icon={MonitorSmartphone} className="m-4" title="Nobody is signed in" />
              ) : (
                <div className="divide-y divide-border">
                  {data.sessions.map((s) => (
                    <div key={s.id} className="flex flex-wrap items-start justify-between gap-2 px-5 py-3 text-xs">
                      <div>
                        <div className="font-medium">
                          {s.user.name} <span className="text-muted-foreground">({s.user.email})</span>
                        </div>
                        <div className="text-xs tabular-nums text-muted-foreground">
                          Signed in until {new Date(s.expiresAt).toLocaleDateString()}
                          {s.ipAddress ? <> · <span className="font-mono">network address {s.ipAddress}</span></> : null}
                        </div>
                      </div>
                      <details className="group text-right">
                        <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-md py-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
                          <ChevronRight aria-hidden className="h-3 w-3 transition-transform group-open:rotate-90" />
                          Sign out
                        </summary>
                        <div className="mt-2 max-w-[14rem] space-y-2 rounded-md border border-border bg-background p-3 text-left">
                          <p className="text-xs text-muted-foreground">Ends this sign-in now. They can sign in again with their password.</p>
                          <Button size="sm" variant="destructive" onClick={() => revokeSession(s.id)}>
                            Sign out this device
                          </Button>
                        </div>
                      </details>
                    </div>
                  ))}
                </div>
              )}
            </Frame>
          </Section>

          <Section
            title="Activity record"
            count={filteredLogs.length}
            description="Kept permanently. Entries cannot be edited or removed."
          >
            <Input
              placeholder="Search activity, e.g. user registered…"
              aria-label="Search the activity record"
              value={auditFilter}
              onChange={(e) => setAuditFilter(e.target.value)}
              className="max-w-xs h-8 text-xs"
            />
            <Frame>
            {filteredLogs.length === 0 ? (
              <EmptyState
                compact
                icon={History}
                className="m-4"
                title={needle ? 'Nothing matches that search' : 'No activity recorded yet'}
                description={needle ? 'Try a shorter word, like "sign" or "plan".' : 'Sign-ups, plan changes and other important actions are recorded here.'}
              />
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>What happened</TableHead>
                      <TableHead>Affected</TableHead>
                      <TableHead>Workspace</TableHead>
                      <TableHead>When</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredLogs.slice(0, 40).map((l) => (
                      <TableRow key={l.id}>
                        <TableCell className="font-medium text-foreground">{plain(l.action)}</TableCell>
                        <TableCell className="text-muted-foreground">
                          {plain(l.entityType)}{' '}
                          <span className="font-mono text-xs" title={`Reference ID: ${l.entityId}`}>· Ref {l.entityId.slice(0, 8)}</span>
                        </TableCell>
                        <TableCell className="text-muted-foreground">{l.workspace?.name ?? 'Whole platform'}</TableCell>
                        <TableCell className="tabular-nums text-muted-foreground">{new Date(l.createdAt).toLocaleString()}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            </Frame>
          </Section>

          <Section title="Customer access keys" count={data.apiKeys.length} description="Keys customers made to connect their own tools.">
            <Frame>
              {data.apiKeys.length === 0 ? (
                <EmptyState compact icon={KeyRound} className="m-4" title="No access keys yet" description="No customer has created one." />
              ) : (
                <div className="divide-y divide-border">
                  {data.apiKeys.map((k) => (
                    <div key={k.id} className="flex items-center justify-between gap-3 px-5 py-3 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium">{k.name} <span className="text-muted-foreground">({k.workspace?.name})</span></div>
                        <div className="font-mono text-xs text-muted-foreground" title="The start of the key, to match what the customer sees">
                          Starts with {k.keyPrefix}
                        </div>
                      </div>
                      <StatusBadge tone={k.revokedAt ? 'neutral' : 'success'} size="sm">
                        {k.revokedAt ? 'Turned off' : 'In use'}
                      </StatusBadge>
                    </div>
                  ))}
                </div>
              )}
            </Frame>
          </Section>
        </>
        );
      }}
      </DataBoundary>
    </AdminPage>
  );
}
