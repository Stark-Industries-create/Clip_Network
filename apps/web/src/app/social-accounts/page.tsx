'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, ExternalLink, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { StatusBadge } from '@/components/ui/status-badge';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { PlatformIcon, ProfilePhoto } from '@/components/ui/profile-photo';
import { PostingRuleEditor } from '@/components/PostingRuleEditor';
import { humanize } from '@/lib/humanize';
import { safeReturnPath } from '@/lib/upgrade';
import { apiRequest, type Creator, type RouteRule, type SocialAccount } from '@/lib/saas-types';
import { Select } from '@/components/ui/select';
import { useConfirm } from '@/components/ui/dialog';

const providers = [
  { id: 'youtube', platform: 'YOUTUBE_SHORTS', label: 'YouTube', note: 'Posts Shorts. Choose public, unlisted or private per channel.', tint: 'bg-red-500/15 text-red-500' },
  { id: 'tiktok', platform: 'TIKTOK', label: 'TikTok', note: 'Sends clips to your TikTok inbox to finish posting.', tint: 'bg-foreground/10 text-foreground' },
  { id: 'instagram', platform: 'INSTAGRAM_REELS', label: 'Instagram', note: 'Posts Reels. Needs a business or creator account.', tint: 'bg-pink-500/15 text-pink-500' },
  { id: 'facebook', platform: 'FACEBOOK_REELS', label: 'Facebook Page', note: 'Posts Reels to a Page you manage.', tint: 'bg-blue-500/15 text-blue-500' },
  { id: 'x', platform: 'X', label: 'X', note: 'Posts the clip with its caption.', tint: 'bg-foreground/10 text-foreground' },
] as const;
type DirectProvider = typeof providers[number]['id'];
type AccountChoice = { id: string; name: string; handle: string; avatarUrl?: string | null };

export default function SocialAccountsPage() {
  const { confirm: askConfirm, dialog: confirmDialog } = useConfirm();
  const { token, notify, user } = useAuth();
  const [accounts, setAccounts] = useState<SocialAccount[] | null>(null);
  const [ready, setReady] = useState<Record<string, boolean> | null>(null);
  const [workspaceAutoPublish, setWorkspaceAutoPublish] = useState<boolean | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [directBusy, setDirectBusy] = useState(false);
  const [selection, setSelection] = useState<{ state: string; choices: AccountChoice[] } | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [checking, setChecking] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [routes, setRoutes] = useState<RouteRule[]>([]);
  const [creators, setCreators] = useState<Creator[] | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    const [list, status, automation, ruleList, creatorList] = await Promise.all([
      apiRequest<SocialAccount[]>('/api/v1/social-accounts', { token }),
      apiRequest<{ id: string; ready: boolean }[]>('/api/v1/social-accounts/providers', { token }),
      apiRequest<{ autoPublishEnabled: boolean }>('/api/v1/workspace/automation', { token }),
      apiRequest<RouteRule[]>('/api/v1/routes', { token }),
      apiRequest<Creator[]>('/api/v1/creators', { token }),
    ]);
    setLoadFailed(!(list.ok && list.json.data) || !ruleList.ok || !creatorList.ok);
    if (ruleList.ok && ruleList.json.data) setRoutes(ruleList.json.data);
    if (creatorList.ok && creatorList.json.data) setCreators(creatorList.json.data);
    setAccounts((prev) => (list.ok && list.json.data ? list.json.data : prev ?? []));
    setReady(status.ok && status.json.data ? Object.fromEntries(status.json.data.map((p) => [p.id, p.ready])) : {});
    if (automation.ok && automation.json.data) setWorkspaceAutoPublish(automation.json.data.autoPublishEnabled);
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const finishDirect = useCallback(async (state: string, code?: string, accountId?: string) => {
    if (!token) return;
    setDirectBusy(true);
    try {
      const res = await apiRequest<{ accountHandle?: string; accountName?: string; choices?: AccountChoice[] }>('/api/v1/social-accounts/direct/complete', {
        method: 'POST', token, body: { state, code, accountId },
      });
      if (!res.ok) {
        notify(typeof res.json.error === 'string' ? res.json.error : 'Could not finish connecting the account. Try again.', 'error');
        return;
      }
      if (res.json.data?.choices) {
        setSelection({ state, choices: res.json.data.choices });
        return;
      }
      setSelection(null);
      // The server makes the posting rule itself when there is only one creator to post from.
      const rules = (res.json.data as { postingRulesAdded?: number } | undefined)?.postingRulesAdded ?? 0;
      const name = res.json.data?.accountName ?? res.json.data?.accountHandle ?? 'account';
      notify(rules ? `Connected ${name}. Your creator's clips post here.` : `Connected ${name}.`, 'success');
      // Onboarding sends the user home once the account is connected; a clip's Publish button sends them back to the clip.
      let next: string | null = null;
      try {
        next = window.sessionStorage.getItem('clipnetwork.afterConnect');
        window.sessionStorage.removeItem('clipnetwork.afterConnect');
      } catch { /* optional */ }
      const back = safeReturnPath(next);
      if (back) { window.location.assign(back); return; }
      await load();
    } catch {
      notify('Could not finish connecting the account. Try connecting again.', 'error');
    } finally {
      setDirectBusy(false);
    }
  }, [load, notify, token]);

  useEffect(() => {
    if (!token) return;
    const url = new URL(window.location.href);
    const state = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    const denied = url.searchParams.has('error');
    if (!state || (!code && !denied)) return;
    for (const key of ['state', 'code', 'error', 'error_description', 'error_reason', 'scope', 'authuser', 'prompt']) {
      url.searchParams.delete(key);
    }
    window.history.replaceState(null, '', url);
    if (denied) { notify('Sign-in was cancelled. Nothing was connected.', 'info'); return; }
    if (code) void finishDirect(state, code);
  }, [finishDirect, notify, token]);

  async function startDirect(provider: DirectProvider) {
    if (!token) return;
    setDirectBusy(true);
    setConnecting(provider);
    try {
      const res = await apiRequest<{ url: string }>(`/api/v1/social-accounts/direct/${provider}/connect`, { method: 'POST', token });
      if (res.ok && res.json.data?.url) {
        // Leaves for the platform's own sign-in page; it returns here with an authorization code.
        window.location.assign(res.json.data.url);
        return;
      }
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not open the sign-in page. Try again.', 'error');
    } catch {
      notify('Could not reach Clip Network. Check your connection and try again.', 'error');
    }
    setDirectBusy(false);
    setConnecting(null);
  }

  async function toggleAuto(id: string, nextVal: boolean) {
    if (!token) return;
    const res = await apiRequest(`/api/v1/social-accounts/${id}/auto-publish`, {
      method: 'PATCH',
      token,
      body: { autoPublishApproved: nextVal },
    });
    await load();
    if (res.ok) notify(nextVal ? 'Account included in Autopilot.' : 'Account left out of Autopilot. Its clips wait for you.', 'info');
    else notify(typeof res.json.error === 'string' ? res.json.error : 'Could not change Autopilot for this account.', 'error');
  }

  async function changeVisibility(account: SocialAccount, visibility: string) {
    if (!token) return;
    const res = await apiRequest(`/api/v1/social-accounts/${account.id}/visibility`, { method: 'PATCH', token, body: { visibility } });
    await load();
    if (res.ok) notify(`New uploads to ${account.accountName} will be ${visibility}.`, 'info');
    else notify(typeof res.json.error === 'string' ? res.json.error : 'Could not change visibility.', 'error');
  }

  async function checkAccount(account: SocialAccount) {
    if (!token) return;
    setChecking(account.id);
    const res = await apiRequest(`/api/v1/social-accounts/${account.id}/refresh`, { method: 'POST', token });
    setChecking(null);
    if (res.ok) notify(`${account.accountName} is connected and up to date.`, 'success');
    else notify(typeof res.json.error === 'string' ? res.json.error : 'Could not check this account.', 'error');
    await load();
  }

  async function makeDefault(account: SocialAccount, isDefault: boolean) {
    if (!token) return;
    const res = await apiRequest(`/api/v1/social-accounts/${account.id}/default`, { method: 'PATCH', token, body: { isDefault } });
    if (res.ok) notify(isDefault ? `${account.accountName} is now the default ${humanize(account.platform)} account.` : 'Default removed.', 'success');
    else notify(typeof res.json.error === 'string' ? res.json.error : 'Could not change the default account.', 'error');
    await load();
  }

  async function disconnect(account: SocialAccount) {
    if (!token || removing || !(await askConfirm({ title: `Disconnect ${account.accountName}?`, description: 'Clips will stop posting to it. You can connect it again any time.', confirmLabel: 'Disconnect', destructive: true }))) return;
    setRemoving(account.id);
    const res = await apiRequest<{ signIn: string; help: string | null }>(`/api/v1/social-accounts/${account.id}`, { method: 'DELETE', token });
    if (res.ok) {
      await load();
      const data = res.json.data;
      notify(data?.signIn === 'REVOKED' ? 'Social account disconnected and its sign-in withdrawn.'
        : `Social account disconnected.${data?.help ? ` ${data.help}` : ''}`, 'info');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not disconnect this account. Try again.', 'error');
    }
    setRemoving(null);
  }

  const isPlatformAdmin = user?.systemRole === 'SUPER_ADMIN';
  const connectedCount = (platform: string) => accounts?.filter((a) => a.platform === platform).length ?? 0;
  const providerFor = (platform: string) => providers.find((p) => p.platform === platform);

  return (
    <AppShell
      title="Social accounts"
      subtitle="Connect the accounts your clips are posted to. You sign in on each platform; we never see your password."
      breadcrumb="DISTRIBUTION / SOCIAL ACCOUNTS"
    >
      <div className="space-y-8">
        {selection && (
          <section role="dialog" aria-label="Choose an account" className="rounded-lg border border-primary/50 bg-card p-5 space-y-3">
            <h2 className="font-display text-sm font-semibold">Which account should clips go to?</h2>
            <p className="text-xs text-muted-foreground">You manage more than one. Pick one now; connect again to add another.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {selection.choices.map((choice) => (
                <Button key={choice.id} variant="outline" disabled={directBusy} className="h-auto justify-start gap-3 py-2.5"
                  onClick={() => void finishDirect(selection.state, undefined, choice.id)}>
                  <ProfilePhoto src={choice.avatarUrl} name={choice.name} size={32} />
                  <span className="min-w-0 text-left">
                    <span className="block truncate">{choice.name}</span>
                    <span className="block truncate text-[11px] text-muted-foreground">{choice.handle}</span>
                  </span>
                </Button>
              ))}
            </div>
            <Button variant="ghost" size="sm" disabled={directBusy} onClick={() => setSelection(null)}>Cancel</Button>
          </section>
        )}

        <section className="space-y-3">
          <div className="flex items-baseline justify-between">
            <h2 className="font-display text-sm font-semibold">Your accounts{accounts?.length ? ` (${accounts.length})` : ''}</h2>
          </div>
          {workspaceAutoPublish === false && accounts?.some((a) => a.autoPublishApproved) && (
            <p className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs text-warning">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Autopilot is off, so clips still wait for approval.{' '}
                <Link href="/settings/workspace" className="underline">Turn it on in Workspace settings</Link>.</span>
            </p>
          )}
          {loadFailed && (
            <div role="alert" className="flex items-center gap-3 text-sm">
              <span>Could not load your accounts.</span>
              <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
            </div>
          )}
          {accounts === null ? (
            <p role="status" className="text-xs text-muted-foreground">Loading accounts…</p>
          ) : accounts.length === 0 ? loadFailed ? null : (
            <div className="rounded-lg border border-dashed border-border p-8 text-center">
              <p className="text-sm font-medium">No accounts connected yet</p>
              <p className="mt-1 text-xs text-muted-foreground">Connect one below and approved clips can be posted to it.</p>
            </div>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border bg-card">
              {accounts.map((a) => {
                const provider = providerFor(a.platform);
                const signedIn = a.integrationMode === 'LIVE_OAUTH' && a.status !== 'NEEDS_RECONNECT';
                const accountRules = routes.filter((r) => r.socialAccountId === a.id);
                const ruleCreatorIds = new Set(accountRules.map((r) => r.creatorId));
                return (
                  <li key={a.id} className="flex flex-wrap items-center justify-between gap-4 p-4">
                    <div className="flex min-w-0 items-center gap-3">
                      <div className="relative shrink-0">
                        <ProfilePhoto src={a.avatarUrl} name={a.accountName} size={44} />
                        <span className={`absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full ring-2 ring-card ${provider?.tint ?? 'bg-muted'}`}>
                          <PlatformIcon platform={a.platform} className="h-3 w-3" />
                        </span>
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium">{a.accountName}</div>
                        <div className="truncate text-xs text-muted-foreground">{provider?.label ?? humanize(a.platform)} · {a.accountHandle}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {signedIn
                            ? <StatusBadge status="CONNECTED" size="sm" dot>Connected</StatusBadge>
                            : <StatusBadge tone="danger" size="sm" dot>{a.status === 'NEEDS_RECONNECT' ? 'Sign in again' : 'Needs sign-in'}</StatusBadge>}
                          {a.isDefault && <Badge variant="outline" className="text-[11px]">Default</Badge>}
                          {a.lastPublishedAt && (
                            <span className="text-[11px] text-muted-foreground">Last post {new Date(a.lastPublishedAt).toLocaleDateString()}</span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      {a.platform === 'YOUTUBE_SHORTS' && (
                        <label className="flex items-center gap-2 text-xs text-muted-foreground">
                          <span>Visibility</span>
                          <Select value={a.visibility ?? 'public'} onChange={(e) => void changeVisibility(a, e.target.value)}
                            className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground">
                            <option value="public">Public</option>
                            <option value="unlisted">Unlisted</option>
                            <option value="private">Private</option>
                          </Select>
                        </label>
                      )}
                      <label className="flex items-center gap-2 text-xs text-muted-foreground"
                        title="When off, Autopilot never posts to this account; its clips wait for you to post them.">
                        <span>Include in Autopilot</span>
                        <Switch checked={a.autoPublishApproved} disabled={!signedIn} onCheckedChange={(v) => void toggleAuto(a.id, v)} />
                      </label>
                      {a.integrationMode === 'LIVE_OAUTH' && (
                        <Button size="sm" variant="ghost" disabled={checking !== null} onClick={() => void checkAccount(a)}>
                          {checking === a.id ? 'Checking…' : 'Check now'}
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => void makeDefault(a, !a.isDefault)}>
                        {a.isDefault ? 'Remove default' : 'Make default'}
                      </Button>
                      {!signedIn && provider && ready?.[provider.id] && (
                        <Button size="sm" variant="outline" disabled={directBusy} onClick={() => void startDirect(provider.id)}>
                          <RefreshCw className="mr-1.5 h-3.5 w-3.5" /> Reconnect
                        </Button>
                      )}
                      <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Disconnect ${a.accountName}`} disabled={removing !== null} onClick={() => void disconnect(a)}>
                        <Trash2 className="h-3.5 w-3.5 text-destructive" />
                      </Button>
                    </div>
                    <div className="flex basis-full flex-wrap items-center gap-2 border-t border-border pt-3">
                      <span className="text-xs text-muted-foreground">Posts clips from</span>
                      <PostingRuleEditor
                        rules={accountRules}
                        ruleLabel={(r) => r.creator?.displayName ?? creators?.find((c) => c.id === r.creatorId)?.displayName ?? 'Creator'}
                        options={(creators ?? []).filter((c) => !ruleCreatorIds.has(c.id)).map((c) => ({ id: c.id, label: c.displayName }))}
                        addLabel="Add creator"
                        pair={(creatorId) => ({ creatorId, socialAccountId: a.id })}
                        empty={creators === null ? null : (
                          <Link href="/creators" className="text-xs text-primary hover:underline">Add a creator first</Link>
                        )}
                        onChanged={load}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="space-y-3">
          <h2 className="font-display text-sm font-semibold">Add an account</h2>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {providers.map(({ id, platform, label, note, tint }) => {
              const available = ready === null ? null : Boolean(ready[id]);
              const linked = connectedCount(platform);
              return (
                <li key={id} className={`flex flex-col gap-3 rounded-lg border border-border bg-card p-4 ${available === false ? 'opacity-60' : ''}`}>
                  <div className="flex items-start gap-3">
                    <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${tint}`}>
                      <PlatformIcon platform={platform} className="h-5 w-5" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-sm font-medium">
                        {label}
                        {linked > 0 && <StatusBadge tone="success" size="sm">{linked} connected</StatusBadge>}
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">{note}</p>
                    </div>
                  </div>
                  {available === false ? (
                    isPlatformAdmin ? (
                      <Button size="sm" variant="outline" asChild className="mt-auto">
                        <Link href="/admin/integrations">Add {label} keys in Integrations</Link>
                      </Button>
                    ) : (
                      <p className="mt-auto text-xs text-muted-foreground">Coming soon. Contact support if you need {label} now.</p>
                    )
                  ) : (
                    <Button size="sm" variant={linked ? 'outline' : 'default'} className="mt-auto" disabled={directBusy || available === null}
                      onClick={() => void startDirect(id)}>
                      <Plus className="mr-1.5 h-3.5 w-3.5" />
                      {connecting === id ? 'Opening sign-in…' : linked ? `Add another ${label} account` : `Connect ${label}`}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <ExternalLink className="h-3 w-3" aria-hidden="true" /> You can revoke access at any time, here or in the platform&apos;s own security settings.
          </p>
        </section>
      </div>
      {confirmDialog}
    </AppShell>
  );
}
