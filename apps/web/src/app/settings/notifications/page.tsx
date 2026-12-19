'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { PageStack, Panel } from '@/components/ui/section';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsFrame } from '@/components/layout/SettingsTabs';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

interface NotifPrefs {
  approvals: boolean;
  failures: boolean;
  billing: boolean;
  security: boolean;
  tips: boolean;
}

export default function NotificationsSettingsPage() {
  const { token, notify } = useAuth();
  const [prefs, setPrefs] = useState<NotifPrefs>({
    approvals: true,
    failures: true,
    billing: true,
    security: true,
    tips: true,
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
    else notify(typeof res.json.error === 'string' ? res.json.error : 'Could not save your notification settings. Try again.', 'error');
  }

  return (
    <AppShell
      title="Notifications"
      subtitle="Emails you get from us."
    >
      <SettingsFrame>
      <PageStack className="max-w-2xl">
        <Panel
          title="Email notifications"
          description="Updates within an hour arrive in one email."
          bodyClassName="space-y-4"
        >
          {loadState === 'error' && (
            <div role="alert" className="flex items-center gap-3 text-sm">
              <span>Could not load your notification settings.</span>
              <Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
            </div>
          )}
          {loadState === 'loading' && (
            <p role="status" className="text-xs text-muted-foreground">Loading your settings…</p>
          )}

          <ul className="divide-y divide-border">
            {[
              { key: 'approvals' as const, label: 'Approval requests', desc: 'When a clip waits for a reviewer.' },
              { key: 'failures' as const, label: 'Failed clips and posts', desc: 'When a clip or post fails.' },
              { key: 'billing' as const, label: 'Billing & usage', desc: 'Paid invoices, failed payments, and 80% of your plan used.' },
              { key: 'security' as const, label: 'Security events', desc: 'Password, team, API key and deletion changes.' },
              { key: 'tips' as const, label: 'Tips and weekly summary', desc: 'Early tips, a Monday summary, and one reminder if you stop using Clip Network.' },
            ].map((item) => (
              <li key={item.key} className="flex items-center justify-between gap-4 py-3.5 text-xs first:pt-0">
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
              </li>
            ))}
          </ul>

          <div className="flex justify-end border-t border-border pt-4">
            <Button size="sm" onClick={savePrefs} disabled={busy || loadState !== 'ready'}>
              {busy ? 'Saving…' : 'Save changes'}
            </Button>
          </div>
        </Panel>
      </PageStack>
      </SettingsFrame>
    </AppShell>
  );
}
