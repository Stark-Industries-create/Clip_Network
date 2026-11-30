'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Copy, KeyRound, Trash2 } from 'lucide-react';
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
      notify('API key created. Copy it now—it is shown only once.', 'success');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not create API key.', 'error');
    }
    setBusy(false);
  }

  async function revoke(id: string) {
    if (!token || revoking) return;
    setRevoking(id);
    const res = await apiRequest(`/api/v1/api-keys/${id}/revoke`, { method: 'POST', token });
    if (res.ok) {
      await load();
      notify('API key revoked.', 'info');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not revoke the key. Try again.', 'error');
    }
    setRevoking(null);
  }

  return (
    <AppShell
      title="API keys"
      subtitle="For developers: let your own tools and scripts use Clip Network with an X-Api-Key header."
      breadcrumb="SETTINGS / API KEYS"
    >
      <SettingsTabs />
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7 rounded-lg border border-border bg-card p-6 space-y-5">
          <form onSubmit={onCreate} className="flex gap-2">
            <Input
              aria-label="Key name"
              placeholder="Key name (e.g. Twitch Webhook Bot)"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Button type="submit" disabled={busy}>
              <KeyRound className="mr-1.5 h-3.5 w-3.5" /> {busy ? 'Generating…' : 'Generate key'}
            </Button>
          </form>

          {createdKey && (
            <div className="rounded-md border border-primary/60 bg-primary/5 p-3.5 space-y-2 text-xs">
              <div className="font-semibold">Copy your new API secret (never shown again):</div>
              <div className="flex items-center gap-2">
                <code className="flex-1 truncate rounded bg-background px-2.5 py-1.5 font-mono">
                  {createdKey}
                </code>
                <Button
                  size="sm"
                  variant="outline"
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
              <span>Could not load your API keys.</span>
              <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
            </div>
          )}
          <div className="divide-y divide-border border-t border-border">
            {keys.length === 0 ? loadState === 'loading' ? (
              <p role="status" className="py-6 text-xs text-muted-foreground">Loading API keys…</p>
            ) : loadState === 'ready' && (
              <p className="py-6 text-xs text-muted-foreground">No API keys created yet.</p>
            ) : (
              keys.map((k) => (
                <div key={k.id} className="flex items-center justify-between py-3 text-xs">
                  <div>
                    <div className="font-medium">{k.name}</div>
                    <div className="font-mono text-muted-foreground">{k.keyPrefix}••••••••</div>
                  </div>
                  {k.revokedAt ? (
                    <Badge variant="outline">Revoked</Badge>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Revoke ${k.name}`}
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

        <div className="lg:col-span-5 rounded-lg border border-border bg-card p-6 space-y-3 h-fit">
          <h2 className="font-display text-sm font-semibold">Usage example</h2>
          <pre className="overflow-x-auto rounded border border-border bg-background p-3.5 font-mono text-[11px]">
{`curl -X GET ${API_BASE}/api/v1/dashboard/summary \\
  -H "X-Api-Key: cn_live_YOUR_KEY"`}
          </pre>
          <p className="text-xs text-muted-foreground">
            Keys are stored as SHA-256 hashes and scoped strictly to your workspace. Revoking a key
            immediately rejects subsequent requests with HTTP 401.
          </p>
        </div>
      </div>
    </AppShell>
  );
}
