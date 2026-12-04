'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, Copy, KeyRound, Trash2 } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsTabs } from '@/components/layout/SettingsTabs';
import { useAuth } from '@/components/providers/AuthProvider';
import { API_BASE, apiRequest, type ApiKeyItem } from '@/lib/saas-types';

export default function ApiKeysPage() {
  const { token, notify } = useAuth();
  const [keys, setKeys] = useState<ApiKeyItem[]>([]);
  const [name, setName] = useState('');
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');

  const load = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<ApiKeyItem[]>('/api/v1/api-keys', { token });
    if (res.ok && res.json.data) setKeys(res.json.data);
    setLoadState(res.ok && res.json.data ? 'ready' : 'error');
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !name.trim() || busy) return;
    setBusy(true);
    const res = await apiRequest<{ rawKey: string }>('/api/v1/api-keys', {
      method: 'POST',
      token,
      body: { name: name.trim() },
    });
    if (res.ok && res.json.data) {
      setCreatedKey(res.json.data.rawKey);
      setName('');
      await load();
      notify('Key created. Copy it now: you will not see it again.', 'success');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not create the key. Try again.', 'error');
    }
    setBusy(false);
  }

  async function revoke(id: string) {
    if (!token || revoking) return;
    setRevoking(id);
    const res = await apiRequest(`/api/v1/api-keys/${id}/revoke`, { method: 'POST', token });
    if (res.ok) {
      await load();
      notify('Key turned off. Apps using it can no longer add clips.', 'info');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not turn off the key. Try again.', 'error');
    }
    setRevoking(null);
  }

  return (
    <AppShell
      title="API keys"
      subtitle="Let another app or tool add clips and read results in your workspace."
      breadcrumb="SETTINGS / API KEYS"
    >
      <SettingsTabs />
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-5 rounded-xl border border-border bg-card/60 p-5 lg:col-span-7">
          <form onSubmit={onCreate} className="flex gap-2">
            <Input
              id="api-key-name"
              aria-label="Key name"
              placeholder="Name it after the app that uses it (e.g. My Discord bot)"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Button type="submit" disabled={busy}>
              <KeyRound className="mr-1.5 h-3.5 w-3.5" /> {busy ? 'Creating…' : 'Create key'}
            </Button>
          </form>

          {createdKey && (
            <div className="rounded-md border border-primary/60 bg-primary/5 p-3.5 space-y-2 text-xs">
              <div className="font-semibold">Copy your new key now. You will not see it again:</div>
              <div className="flex items-center gap-2">
                <code className="flex-1 truncate rounded bg-background px-2.5 py-1.5 font-mono">
                  {createdKey}
                </code>
                <Button
                  size="sm"
                  variant="outline"
                  aria-label="Copy key"
                  onClick={() => {
                    void navigator.clipboard.writeText(createdKey);
                    notify('Copied to clipboard.', 'success');
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          )}

          {loadState === 'error' && (
            <div role="alert" className="flex items-center gap-3 text-sm">
              <span>Could not load your keys.</span>
              <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
            </div>
          )}
          <div className="divide-y divide-border border-t border-border">
            {keys.length === 0 ? loadState === 'loading' ? (
              <p role="status" className="py-6 text-xs text-muted-foreground">Loading keys…</p>
            ) : loadState === 'ready' && (
              <div className="pt-4">
                <EmptyState
                  compact
                  icon={KeyRound}
                  title="No API keys yet"
                  description="Give the key a name above, then create it. You see the full key only once."
                  action={{ label: 'Name your first key', onClick: () => document.getElementById('api-key-name')?.focus(), icon: KeyRound }}
                />
              </div>
            ) : (
              keys.map((k) => (
                <div key={k.id} className="flex items-center justify-between py-3 text-xs">
                  <div>
                    <div className="font-medium">{k.name}</div>
                    <div className="font-mono text-muted-foreground">{k.keyPrefix}••••••••</div>
                  </div>
                  {k.revokedAt ? (
                    <Badge variant="outline">Turned off</Badge>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Turn off ${k.name}`}
                      disabled={revoking !== null}
                      onClick={() => revoke(k.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-destructive" />
                    </Button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        {/* Reference material, closed by default. */}
        <details className="group h-fit rounded-xl border border-border bg-card/60 lg:col-span-5">
          <summary className="flex cursor-pointer list-none items-center justify-between rounded-xl px-5 py-3 text-[11px] font-mono text-muted-foreground transition-colors duration-150 ease-out motion-reduce:transition-none hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
            How to use a key
            <ChevronDown aria-hidden className="h-3.5 w-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none group-open:rotate-180" />
          </summary>
          <div className="space-y-3 border-t border-border p-5">
            <p className="text-xs text-muted-foreground">Paste the key into the other app's settings. If you are setting it up yourself, send it like this:</p>
            <pre className="overflow-x-auto rounded border border-border bg-background p-3.5 font-mono text-[11px]">
{`curl -X GET ${API_BASE}/api/v1/dashboard/summary \\
  -H "X-Api-Key: cn_live_YOUR_KEY"`}
            </pre>
            <p className="text-xs text-muted-foreground">
              We never keep a readable copy of your key, and a key only works for this workspace. Once you turn a
              key off, anything using it stops working straight away.
            </p>
          </div>
        </details>
      </div>
    </AppShell>
  );
}
