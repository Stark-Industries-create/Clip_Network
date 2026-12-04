'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ChevronRight, History, KeyRound, MonitorSmartphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { AppShell } from '@/components/layout/AppShell';
import { AdminSubnav } from '@/components/admin/AdminSubnav';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';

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
}

/** "WorkspaceMember" -> "Workspace member", "USER_REGISTERED" -> "User registered". */
function plain(value: string) {
  if (/^[A-Z0-9_]+$/.test(value)) return humanize(value);
  const spaced = value.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export default function AdminSecurityPage() {
  const { token, notify } = useAuth();
  const [data, setData] = useState<SecurityPayload | null>(null);
  const [auditFilter, setAuditFilter] = useState('');

  const load = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<SecurityPayload>('/api/v1/admin/security', { token });
    if (res.ok && res.json.data) setData(res.json.data);
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function revokeSession(sessionId: string) {
    if (!token) return;
    const res = await apiRequest(`/api/v1/admin/sessions/${sessionId}/revoke`, {
      method: 'POST',
      token,
    });
    if (res.ok) {
      await load();
      notify('Signed out on that device.', 'success');
    }
  }

  const needle = auditFilter.trim().toLowerCase();
  const filteredLogs = (data?.auditLogs ?? []).filter(
    (l) => !needle || l.action.toLowerCase().includes(needle) || plain(l.action).toLowerCase().includes(needle),
  );

  return (
    <AppShell
      title="Security & activity"
      subtitle="Who is signed in right now, the access keys customers created, and a record of every important change."
      breadcrumb="Admin / Security & activity"
      requireSuperAdmin
    >
      <AdminSubnav />

      {!data ? (
        <p role="status" className="text-xs text-muted-foreground">Loading…</p>
      ) : (
        <div className="space-y-6">
          <section className="overflow-hidden rounded-lg border border-border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3.5">
              <div>
                <h2 className="font-display text-sm font-semibold">
                  Activity record <span className="tabular-nums text-muted-foreground">({filteredLogs.length})</span>
                </h2>
                <p className="text-[11px] text-muted-foreground">Kept permanently. Entries cannot be edited or removed.</p>
              </div>
              <Input
                placeholder="Search activity, e.g. user registered…"
                aria-label="Search the activity record"
                value={auditFilter}
                onChange={(e) => setAuditFilter(e.target.value)}
                className="max-w-xs h-8 text-xs"
              />
            </div>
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
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-border">
                    <tr className="font-mono text-[11px] text-muted-foreground">
                      <th className="p-3 font-normal">What happened</th>
                      <th className="p-3 font-normal">Affected</th>
                      <th className="p-3 font-normal">Workspace</th>
                      <th className="p-3 font-normal">When</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {filteredLogs.slice(0, 40).map((l) => (
                      <tr key={l.id}>
                        <td className="p-3 font-medium text-foreground">{plain(l.action)}</td>
                        <td className="p-3 text-muted-foreground">
                          {plain(l.entityType)}{' '}
                          <span className="font-mono text-[11px]" title={`Reference ID: ${l.entityId}`}>· Ref {l.entityId.slice(0, 8)}</span>
                        </td>
                        <td className="p-3 text-muted-foreground">{l.workspace?.name ?? 'Whole platform'}</td>
                        <td className="p-3 tabular-nums text-muted-foreground">{new Date(l.createdAt).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <div className="grid gap-6 lg:grid-cols-12">
            <section className="lg:col-span-7 overflow-hidden rounded-lg border border-border bg-card">
              <h2 className="border-b border-border px-5 py-3.5 font-display text-sm font-semibold">
                Signed in right now <span className="tabular-nums text-muted-foreground">({data.sessions.length})</span>
              </h2>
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
                        <div className="text-[11px] tabular-nums text-muted-foreground">
                          Signed in until {new Date(s.expiresAt).toLocaleDateString()}
                          {s.ipAddress ? <> · <span className="font-mono">network address {s.ipAddress}</span></> : null}
                        </div>
                      </div>
                      <details className="group text-right">
                        <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-md py-1 text-[11px] text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
                          <ChevronRight aria-hidden className="h-3 w-3 transition-transform group-open:rotate-90" />
                          Sign out
                        </summary>
                        <div className="mt-2 max-w-[14rem] space-y-2 rounded-md border border-border bg-background p-3 text-left">
                          <p className="text-[11px] text-muted-foreground">Ends this sign-in now. They can sign in again with their password.</p>
                          <Button size="sm" variant="destructive" onClick={() => revokeSession(s.id)}>
                            Sign out this device
                          </Button>
                        </div>
                      </details>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="lg:col-span-5 overflow-hidden rounded-lg border border-border bg-card">
              <div className="border-b border-border px-5 py-3.5">
                <h2 className="font-display text-sm font-semibold">
                  Customer access keys <span className="tabular-nums text-muted-foreground">({data.apiKeys.length})</span>
                </h2>
                <p className="text-[11px] text-muted-foreground">Keys customers made to connect their own tools.</p>
              </div>
              {data.apiKeys.length === 0 ? (
                <EmptyState compact icon={KeyRound} className="m-4" title="No access keys yet" description="No customer has created one." />
              ) : (
                <div className="divide-y divide-border">
                  {data.apiKeys.map((k) => (
                    <div key={k.id} className="flex items-center justify-between gap-3 px-5 py-3 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium">{k.name} <span className="text-muted-foreground">({k.workspace?.name})</span></div>
                        <div className="font-mono text-[11px] text-muted-foreground" title="The start of the key, to match what the customer sees">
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
            </section>
          </div>
        </div>
      )}
    </AppShell>
  );
}
