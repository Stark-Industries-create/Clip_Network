'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest, type Creator, type RouteRule, type SocialAccount } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';

export default function RoutesPage() {
  const { token, notify } = useAuth();
  const [creators, setCreators] = useState<Creator[]>([]);
  const [accounts, setAccounts] = useState<SocialAccount[]>([]);
  const [routes, setRoutes] = useState<RouteRule[]>([]);
  const [creatorId, setCreatorId] = useState('');
  const [socialAccountId, setSocialAccountId] = useState('');
  const [minScore, setMinScore] = useState(75);
  const [hashtags, setHashtags] = useState('');
  const [busy, setBusy] = useState(false);
  // The rule whose delete button was pressed once; a second press deletes it.
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    const [cRes, aRes, rRes] = await Promise.all([
      apiRequest<Creator[]>('/api/v1/creators', { token }),
      apiRequest<SocialAccount[]>('/api/v1/social-accounts', { token }),
      apiRequest<RouteRule[]>('/api/v1/routes', { token }),
    ]);
    if (cRes.ok && cRes.json.data) {
      setCreators(cRes.json.data);
      if (cRes.json.data[0] && !creatorId) setCreatorId(cRes.json.data[0].id);
    }
    if (aRes.ok && aRes.json.data) {
      setAccounts(aRes.json.data);
      // Start with the workspace's default account when there is one.
      const preferred = aRes.json.data.find((a) => a.isDefault) ?? aRes.json.data[0];
      if (preferred && !socialAccountId) setSocialAccountId(preferred.id);
    }
    if (rRes.ok && rRes.json.data) setRoutes(rRes.json.data);
    setLoadFailed([cRes, aRes, rRes].some((r) => !r.ok));
  }, [token, creatorId, socialAccountId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !creatorId || !socialAccountId || busy) return;
    setBusy(true);
    const res = await apiRequest('/api/v1/routes', {
      method: 'POST',
      token,
      body: {
        creatorId,
        socialAccountId,
        minComplianceScore: minScore,
        hashtags: hashtags.split(',').map((s) => s.trim()).filter(Boolean),
      },
    });
    if (res.ok) {
      await load();
      // A new rule also takes the creator's clips of the last 14 days; approved ones post now.
      const sent = (res.json.data as { backfilledPosts?: number } | undefined)?.backfilledPosts ?? 0;
      notify(sent ? `Posting rule saved. ${sent} recent ${sent === 1 ? 'clip was' : 'clips were'} added to this account.` : 'Posting rule saved.', 'success');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not save this rule. It may already exist.', 'error');
    }
    setBusy(false);
  }

  async function toggleRoute(id: string, enabled: boolean) {
    if (!token || busy) return;
    setBusy(true);
    const res = await apiRequest(`/api/v1/routes/${id}`, { method: 'PATCH', token, body: { enabled } });
    if (!res.ok) {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not update this rule. Try again.', 'error');
    }
    await load();
    setBusy(false);
  }

  async function deleteRoute(id: string) {
    if (!token || busy) return;
    if (confirmDelete !== id) { setConfirmDelete(id); return; }
    setConfirmDelete(null);
    setBusy(true);
    const res = await apiRequest(`/api/v1/routes/${id}`, { method: 'DELETE', token });
    if (res.ok) {
      notify('Posting rule deleted.', 'info');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not delete this rule. Try again.', 'error');
    }
    await load();
    setBusy(false);
  }

  return (
    <AppShell
      title="Posting rules"
      subtitle="Choose which account each creator's clips post to."
    >
      {loadFailed && (
        <div role="alert" className="mb-4 flex items-center gap-3 text-sm">
          <span>Some of your posting rules could not load.</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-12">
        <form
          onSubmit={onCreate}
          className="lg:col-span-4 rounded-lg border border-border bg-card p-5 space-y-3.5 h-fit"
        >
          <h2 className="font-display text-sm font-semibold">New posting rule</h2>
          <div className="space-y-1">
            <Label>Creator</Label>
            <select
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-xs"
              value={creatorId}
              onChange={(e) => setCreatorId(e.target.value)}
            >
              <option value="">{creators.length ? 'Select creator' : 'No creators yet'}</option>
              {creators.map((c) => (
                <option key={c.id} value={c.id}>{c.displayName} (@{c.handle})</option>
              ))}
            </select>
            {!creators.length && <Link href="/dashboard" className="text-xs text-primary hover:underline">Add a creator first</Link>}
          </div>
          <div className="space-y-1">
            <Label>Post to account</Label>
            <select
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-xs"
              value={socialAccountId}
              onChange={(e) => setSocialAccountId(e.target.value)}
            >
              <option value="">{accounts.length ? 'Select social account' : 'No accounts connected yet'}</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>{a.accountHandle} ({humanize(a.platform)})</option>
              ))}
            </select>
            {!accounts.length && <Link href="/social-accounts" className="text-xs text-primary hover:underline">Connect an account first</Link>}
          </div>
          <div className="space-y-1">
            <Label>Minimum brand-check score (0–100)</Label>
            <Input
              type="number"
              min={0}
              max={100}
              value={minScore}
              onChange={(e) => setMinScore(Number(e.target.value))}
            />
          </div>
          <div className="space-y-1">
            <Label>Hashtags (comma-separated)</Label>
            <Input value={hashtags} onChange={(e) => setHashtags(e.target.value)} />
          </div>
          <Button type="submit" className="w-full" disabled={busy || !creatorId || !socialAccountId}>
            {busy ? 'Saving…' : 'Save rule'}
          </Button>
        </form>

        <div className="lg:col-span-8 rounded-lg border border-border bg-card overflow-hidden">
          <div className="border-b border-border px-5 py-3.5 text-sm font-display font-semibold">
            Posting rules ({routes.length})
          </div>
          {routes.length === 0 ? (
            <div className="p-8 text-center text-xs text-muted-foreground">
              No posting rules yet. Pick a creator and an account so clips that pass your brand rules get posted there.
            </div>
          ) : (
            <div className="divide-y divide-border">
              {routes.map((r) => (
                <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">@{r.creator?.handle}</Badge>
                    <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
                    <Badge variant="secondary">Score {r.minComplianceScore}+</Badge>
                    <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
                    <span className="font-medium">{r.socialAccount?.accountHandle}</span>
                    <span className="text-[11px] text-muted-foreground">
                      ({r.socialAccount?.autoPublishApproved ? 'Auto-post on for this account' : 'Posts after approval'})
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <Switch checked={r.enabled} disabled={busy} aria-label="Rule on or off" onCheckedChange={(v) => void toggleRoute(r.id, v)} />
                    {confirmDelete === r.id ? (
                      <Button size="sm" variant="destructive" disabled={busy} onClick={() => void deleteRoute(r.id)}>Confirm delete</Button>
                    ) : (
                      <Button size="icon" variant="ghost" className="h-8 w-8" disabled={busy} aria-label="Delete rule" onClick={() => void deleteRoute(r.id)}>
                        <Trash2 className="h-3.5 w-3.5 text-destructive" />
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
