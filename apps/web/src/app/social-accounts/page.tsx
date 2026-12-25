'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, ChevronDown, ExternalLink, Plus, RefreshCw, Share2, Trash2 } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { StatusBadge } from '@/components/ui/status-badge';
import { AppShell } from '@/components/layout/AppShell';
import { PublishTabs } from '@/components/layout/PublishTabs';
import { useAuth } from '@/components/providers/AuthProvider';
import { PlatformIcon, ProfilePhoto } from '@/components/ui/profile-photo';
import { PostingRuleEditor } from '@/components/PostingRuleEditor';
import { humanize } from '@/lib/humanize';
import { safeReturnPath } from '@/lib/upgrade';
import { apiRequest, type Creator, type RouteRule, type SocialAccount } from '@/lib/saas-types';
import { Select } from '@/components/ui/select';
import { useConfirm } from '@/components/ui/dialog';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';
import { PageStack, Section } from '@/components/ui/section';
import { LoadError } from '@/components/ui/alert';

const providers = [
  { id: 'youtube', platform: 'YOUTUBE_SHORTS', label: 'YouTube', note: 'Posts Shorts.', tint: 'bg-red-500/15 text-red-500' },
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
  const [openSettings, setOpenSettings] = useState<string | null>(null);

  /** The header button: bring the platform choices into view and put focus on the first one that can connect. */
  const showConnectChoices = useCallback(() => {
    const section = document.getElementById('add-account');
    if (!section) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    section.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    section.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus({ preventScroll: true });
  }, []);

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
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not open sign-in. Try again.', 'error');
    } catch {
      notify('Could not open sign-in. Try again.', 'error');
    }
    setDirectBusy(false);
    setConnecting(null);
  }

  async function toggleAuto(id: string, nextVal: boolean) {
    if (!token) return;
    // The switch moves with the finger; load() below puts back what the server really holds.
    setAccounts((list) => list && list.map((account) => (account.id === id ? { ...account, autoPublishApproved: nextVal } : account)));
    const res = await apiRequest(`/api/v1/social-accounts/${id}/auto-publish`, {
      method: 'PATCH',
      token,
      body: { autoPublishApproved: nextVal },
    });
    await load();
    if (res.ok) notify(nextVal ? 'Account included in Autopilot.' : 'Account left out of Autopilot. Its clips wait for you.', 'info');
    else notify(typeof res.json.error === 'string' ? res.json.error : 'Could not change Autopilot for this account. Try again.', 'error');
  }

  async function changeVisibility(account: SocialAccount, visibility: string) {
    if (!token) return;
    const res = await apiRequest(`/api/v1/social-accounts/${account.id}/visibility`, { method: 'PATCH', token, body: { visibility } });
    await load();
    if (res.ok) notify(`New uploads to ${account.accountName} will be ${visibility}.`, 'info');
    else notify(typeof res.json.error === 'string' ? res.json.error : 'Could not change visibility. Try again.', 'error');
  }

  async function changeTrialReels(account: SocialAccount, value: string) {
    if (!token) return;
    const trialReels = value === 'off' ? null : value;
    const res = await apiRequest(`/api/v1/social-accounts/${account.id}/trial-reels`, { method: 'PATCH', token, body: { trialReels } });
    await load();
    if (res.ok) {
      notify(trialReels ? `New Reels on ${account.accountName} go to non-followers first.` : `New Reels on ${account.accountName} go to followers as usual.`, 'info');
    } else notify(typeof res.json.error === 'string' ? res.json.error : 'Could not change trial reels. Try again.', 'error');
  }

  async function checkAccount(account: SocialAccount) {
    if (!token) return;
    setChecking(account.id);
    const res = await apiRequest(`/api/v1/social-accounts/${account.id}/refresh`, { method: 'POST', token });
    setChecking(null);
    if (res.ok) notify(`${account.accountName} is connected and up to date.`, 'success');
    else notify(typeof res.json.error === 'string' ? res.json.error : 'Could not check this account. Try again.', 'error');
    await load();
  }

  async function makeDefault(account: SocialAccount, isDefault: boolean) {
    if (!token) return;
    const res = await apiRequest(`/api/v1/social-accounts/${account.id}/default`, { method: 'PATCH', token, body: { isDefault } });
    if (res.ok) notify(isDefault ? `${account.accountName} is now the default ${humanize(account.platform)} account.` : 'Default removed.', 'success');
    else notify(typeof res.json.error === 'string' ? res.json.error : 'Could not change the default account. Try again.', 'error');
    await load();
  }

  async function disconnect(account: SocialAccount) {
    if (!token || removing || !(await askConfirm({ title: `Disconnect ${account.accountName}?`, description: 'Clips stop posting to this account.', confirmLabel: 'Disconnect', destructive: true }))) return;
    setRemoving(account.id);
    const res = await apiRequest<{ signIn: string; help: string | null }>(`/api/v1/social-accounts/${account.id}`, { method: 'DELETE', token });
    if (res.ok) {
      await load();
      const data = res.json.data;
      notify(data?.signIn === 'REVOKED' ? 'Account disconnected and its sign-in withdrawn.'
        : `Account disconnected.${data?.help ? ` ${data.help}` : ''}`, 'info');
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
      subtitle="Where your clips post. We never see your password."
      actions={(
        <Button onClick={showConnectChoices} disabled={directBusy}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" /> Connect an account
        </Button>
      )}
    >
      <PublishTabs />
      <PageStack>
        {selection && (
          <section role="dialog" aria-label="Choose an account" className="rounded-xl border border-border bg-card p-5 space-y-3">
            <h2 className="font-display text-sm font-semibold">Which account should clips go to?</h2>
            <p className="text-xs text-muted-foreground">Pick one. Connect again to add another.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {selection.choices.map((choice) => (
                <Button key={choice.id} variant="outline" disabled={directBusy} className="h-auto justify-start gap-3 py-2.5"
                  onClick={() => void finishDirect(selection.state, undefined, choice.id)}>
                  <ProfilePhoto src={choice.avatarUrl} name={choice.name} size={32} />
                  <span className="min-w-0 text-left">
                    <span className="block truncate">{choice.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{choice.handle}</span>
                  </span>
                </Button>
              ))}
            </div>
            <Button variant="ghost" size="sm" disabled={directBusy} onClick={() => setSelection(null)}>Cancel</Button>
          </section>
        )}

        <Section id="your-accounts" title="Your accounts" count={accounts?.length ? accounts.length : undefined}>
          {workspaceAutoPublish === false && accounts?.some((a) => a.autoPublishApproved) && (
            <p className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-warning">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Autopilot is off, so clips still wait for approval.{' '}
                <Link href="/settings/workspace" className="underline">Turn it on in Workspace settings</Link>.</span>
            </p>
          )}
          {loadFailed && (
            <LoadError message="Could not load your accounts." onRetry={() => void load()} />
          )}
          {accounts === null ? (
            <SkeletonRegion label="Loading accounts" className="divide-y divide-border overflow-hidden rounded-xl border border-border surface">
              {Array.from({ length: 2 }, (_, i) => (
                <div key={i} className="flex items-center gap-4 px-4 py-3">
                  <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
                  <div className="flex-1 space-y-2"><Skeleton className="h-4 w-40" /><Skeleton className="h-3 w-56" /></div>
                  <Skeleton className="hidden h-8 w-24 sm:block" />
                </div>
              ))}
            </SkeletonRegion>
          ) : accounts.length === 0 ? loadFailed ? null : (
            <EmptyState
              compact
              icon={Share2}
              title="No accounts connected yet"
              description="Connect YouTube, TikTok, Instagram, Facebook or X to post approved clips."
              action={{ label: 'Connect an account', icon: Plus, onClick: showConnectChoices }}
            />
          ) : (
            <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border surface">
              {accounts.map((a) => {
                const provider = providerFor(a.platform);
                const signedIn = a.integrationMode === 'LIVE_OAUTH' && a.status !== 'NEEDS_RECONNECT';
                const canSignIn = Boolean(provider && ready?.[provider.id]);
                const accountRules = routes.filter((r) => r.socialAccountId === a.id);
                const ruleCreatorIds = new Set(accountRules.map((r) => r.creatorId));
                const open = openSettings === a.id;
                const panelId = `account-settings-${a.id}`;
                return (
                  <li key={a.id} className={signedIn ? undefined : 'bg-destructive/[0.04]'}>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                      <div className="relative shrink-0">
                        <ProfilePhoto src={a.avatarUrl} name={a.accountName} size={36} />
                        <span className={`absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full ring-2 ring-card ${provider?.tint ?? 'bg-muted'}`}>
                          <PlatformIcon platform={a.platform} className="h-2.5 w-2.5" />
                        </span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-sm font-medium">{a.accountName}</span>
                          {a.isDefault && <Badge variant="outline" className="shrink-0 text-xs">Default</Badge>}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                          <span className="truncate">{provider?.label ?? humanize(a.platform)} · {a.accountHandle}</span>
                          <span aria-hidden="true">·</span>
                          <span>{a.lastPublishedAt ? `Last post ${new Date(a.lastPublishedAt).toLocaleDateString()}` : 'No posts yet'}</span>
                          {creators !== null && accountRules.length > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>Posts from {accountRules.length} {accountRules.length === 1 ? 'creator' : 'creators'}</span>
                            </>
                          )}
                          {a.platform === 'YOUTUBE_SHORTS' && a.visibility === 'private' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <button type="button" onClick={() => setOpenSettings(a.id)}
                                title="New posts go up as private, so nobody sees them until you make them public"
                                className="rounded text-warning underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                                Posts as private
                              </button>
                            </>
                          )}
                          {creators !== null && accountRules.length === 0 && signedIn && (
                            <>
                              <span aria-hidden="true">·</span>
                              <button type="button" onClick={() => setOpenSettings(a.id)}
                                className="rounded text-warning underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                                No creator posts here yet
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {signedIn
                          ? <StatusBadge status="CONNECTED" size="sm" dot>Connected</StatusBadge>
                          : <StatusBadge tone="danger" size="sm" dot>{a.status === 'NEEDS_RECONNECT' ? 'Signed out' : 'Needs sign-in'}</StatusBadge>}
                        {!signedIn && provider && canSignIn && (
                          <Button size="sm" disabled={directBusy} onClick={() => void startDirect(provider.id)}>
                            <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                            {connecting === provider.id ? 'Opening sign-in…' : 'Sign in again'}
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" aria-expanded={open} aria-controls={panelId}
                          aria-label={`Settings for ${a.accountName}`}
                          onClick={() => setOpenSettings(open ? null : a.id)}>
                          Settings
                          <ChevronDown className={`ml-1 h-3.5 w-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
                        </Button>
                      </div>
                    </div>
                    {open && (
                      <div id={panelId} className="space-y-3 border-t border-border bg-background/40 px-4 py-3">
                        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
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
                          {a.platform === 'INSTAGRAM_REELS' && (
                            <label className="flex items-center gap-2 text-xs text-muted-foreground"
                              title="A trial reel is shown to people who don't follow the account first, so a clip can be tested without your followers seeing it.">
                              <span>Trial reels</span>
                              <Select value={a.trialReels ?? 'off'} disabled={!signedIn} onChange={(e) => void changeTrialReels(a, e.target.value)}
                                className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground">
                                <option value="off">Off: post to followers</option>
                                <option value="SS_PERFORMANCE">On: share to followers if it does well</option>
                                <option value="MANUAL">On: I share it from the Instagram app</option>
                              </Select>
                            </label>
                          )}
                          <label className="flex items-center gap-2 text-xs text-muted-foreground"
                            title="When off, Autopilot never posts here. Its clips wait for you.">
                            <span>Include in Autopilot</span>
                            <Switch checked={a.autoPublishApproved} disabled={!signedIn} onCheckedChange={(v) => void toggleAuto(a.id, v)} />
                          </label>
                          <div className="flex flex-wrap items-center gap-1 sm:ml-auto">
                            {a.integrationMode === 'LIVE_OAUTH' && (
                              <Button size="sm" variant="ghost" disabled={checking !== null} onClick={() => void checkAccount(a)}>
                                {checking === a.id ? 'Checking…' : 'Check now'}
                              </Button>
                            )}
                            <Button size="sm" variant="ghost" onClick={() => void makeDefault(a, !a.isDefault)}>
                              {a.isDefault ? 'Remove default' : 'Make default'}
                            </Button>
                            <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={removing !== null}
                              aria-label={`Disconnect ${a.accountName}`} onClick={() => void disconnect(a)}>
                              <Trash2 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> Disconnect
                            </Button>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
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
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        <Section id="add-account" className="scroll-mt-24" title={accounts?.length ? 'Add another account' : 'Connect an account'}>
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
            {providers.map(({ id, platform, label, note, tint }) => {
              const available = ready === null ? null : Boolean(ready[id]);
              const linked = connectedCount(platform);
              return (
                <li key={id} className={`flex items-center gap-3 rounded-xl border border-border surface p-3 ${available === false ? 'opacity-60' : ''}`}>
                  <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${tint}`}>
                    <PlatformIcon platform={platform} className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-sm font-medium">
                      <span className="truncate">{label}</span>
                      {linked > 0 && <span className="shrink-0 text-xs font-normal text-muted-foreground">· {linked} connected</span>}
                    </div>
                    <p className="line-clamp-2 text-xs leading-snug text-muted-foreground">{note}</p>
                  </div>
                  {available === false ? (
                    isPlatformAdmin ? (
                      <Button size="sm" variant="outline" asChild className="shrink-0">
                        <Link href="/admin/integrations" aria-label={`Set up ${label} in Integrations`}>Set up</Link>
                      </Button>
                    ) : (
                      <span className="shrink-0 text-xs text-muted-foreground" title={`Contact support if you need ${label} now.`}>Coming soon</span>
                    )
                  ) : (
                    <Button size="sm"
                      // Outlined: the page's one lime button is Connect an account at the top.
                      variant="outline" className="shrink-0" disabled={directBusy || available === null}
                      aria-label={linked ? `Add another ${label} account` : `Connect ${label}`}
                      onClick={() => void startDirect(id)}>
                      {connecting === id ? 'Opening…' : linked ? 'Add' : 'Connect'}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <ExternalLink className="h-3 w-3" aria-hidden="true" /> You can revoke access at any time, here or in the platform&apos;s own security settings.
          </p>
        </Section>
      </PageStack>
      {confirmDialog}
    </AppShell>
  );
}
