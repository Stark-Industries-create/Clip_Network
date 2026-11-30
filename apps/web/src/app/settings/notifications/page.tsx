'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsTabs } from '@/components/layout/SettingsTabs';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

interface NotifPrefs {
  approvals: boolean;
  failures: boolean;
  billing: boolean;
  security: boolean;
}

export default function NotificationsSettingsPage() {
  const { token, notify } = useAuth();
  const [prefs, setPrefs] = useState<NotifPrefs>({
    approvals: true,
    failures: true,
    billing: true,
    security: true,
  });
  const [busy, setBusy] = useState(false);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');

  const load = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<NotifPrefs>('/api/v1/account/notifications', { token });
    if (res.ok && res.json.data) setPrefs(res.json.data);
    setLoadState(res.ok && res.json.data ? 'ready' : 'error');
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function savePrefs() {
    if (!token || busy) return;
    setBusy(true);
    const res = await apiRequest('/api/v1/account/notifications', {
      method: 'PATCH',
      token,
      body: prefs,
    });
    setBusy(false);
    if (res.ok) notify('Notification preferences saved.', 'success');
    else notify(typeof res.json.error === 'string' ? res.json.error : 'Could not save your preferences. Try again.', 'error');
  }

  return (
    <AppShell
      title="Notifications"
      subtitle="Choose which emails you get about approvals, failures, billing and account security."
      breadcrumb="SETTINGS / NOTIFICATIONS"
    >
      <SettingsTabs />
      <div className="max-w-2xl rounded-lg border border-border bg-card p-6 space-y-4">
        {loadState === 'error' && (
          <div role="alert" className="flex items-center gap-3 text-sm">
            <span>Could not load your notification settings.</span>
            <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
          </div>
        )}
        {loadState === 'loading' && (
          <p role="status" className="text-xs text-muted-foreground">Loading your settings…</p>
        )}
        <div className="rounded border border-border bg-background px-3.5 py-2.5 text-xs text-muted-foreground">
          Everything also shows under the bell at the top of the page. These switches choose what we email you; if several things happen within an hour, they come together in one email.
        </div>

        {[
          { key: 'approvals' as const, label: 'Approval requests', desc: 'Tell reviewers when a clip is waiting for approval.' },
          { key: 'failures' as const, label: 'Failed clips and posts', desc: 'Tell me when a clip or post fails.' },
          { key: 'billing' as const, label: 'Billing & usage', desc: 'Tell me about paid invoices, failed payments, and when I have used 80% of my plan.' },
          { key: 'security' as const, label: 'Security events', desc: 'Tell me about password changes, team changes, new developer keys, and deletion requests.' },
        ].map((item) => (
          <div key={item.key} className="flex items-center justify-between border-t border-border pt-3.5 text-xs">
            <div>
              <div className="font-medium text-foreground">{item.label}</div>
              <div className="text-muted-foreground">{item.desc}</div>
            </div>
            <Switch
              aria-label={item.label}
              disabled={loadState !== 'ready'}
              checked={prefs[item.key]}
              onCheckedChange={(v) => setPrefs((p) => ({ ...p, [item.key]: v }))}
            />
          </div>
        ))}

        <div className="pt-2 flex justify-end">
          <Button size="sm" onClick={savePrefs} disabled={busy || loadState !== 'ready'}>
            {busy ? 'Saving...' : 'Save changes'}
          </Button>
        </div>
      </div>
    </AppShell>
  );
}
