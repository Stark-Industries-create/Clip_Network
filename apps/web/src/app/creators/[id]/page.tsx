'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { PlatformIcon, ProfilePhoto } from '@/components/ui/profile-photo';
import { AppShell } from '@/components/layout/AppShell';
import { PostingRuleEditor } from '@/components/PostingRuleEditor';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest, type ClipJob, type Creator, type RouteRule, type SocialAccount } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import type { EditingStyle, EditingStyleList } from '@/lib/editing-style';
import { Select } from '@/components/ui/select';

const PLATFORM_LABELS: Record<string, string> = { TWITCH: 'Twitch', YOUTUBE: 'YouTube', KICK: 'Kick' };

interface CreatorDetail extends Creator {
  editingStyleId?: string | null;
  routes: RouteRule[];
  clips: ClipJob[];
}

export default function CreatorDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { token, notify } = useAuth();
  const [creator, setCreator] = useState<CreatorDetail | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [channelUrl, setChannelUrl] = useState('');
  const [spokenLanguage, setSpokenLanguage] = useState('auto');
  const [editingStyleId, setEditingStyleId] = useState('');
  const [styles, setStyles] = useState<EditingStyle[]>([]);
  const [checking, setChecking] = useState(false);
  const [topics, setTopics] = useState('');
  const [banned, setBanned] = useState('');
  const [disallowLogos, setDisallowLogos] = useState(true);
  const [autoMonitorEnabled, setAutoMonitorEnabled] = useState(true);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [rules, setRules] = useState<RouteRule[] | null>(null);
  const [accounts, setAccounts] = useState<SocialAccount[] | null>(null);

  const load = useCallback(async () => {
    if (!token || !id) return;
    const res = await apiRequest<CreatorDetail>(`/api/v1/creators/${id}`, { token });
    if (res.ok && res.json.data) {
      setCreator(res.json.data);
      setDisplayName(res.json.data.displayName);
      setChannelUrl(res.json.data.channelUrl);
      setSpokenLanguage(res.json.data.spokenLanguage ?? 'auto');
      setEditingStyleId(res.json.data.editingStyleId ?? '');
      setTopics(res.json.data.requiredTopics.join(', '));
      setBanned(res.json.data.bannedKeywords.join(', '));
      setDisallowLogos(res.json.data.disallowLogos);
      setAutoMonitorEnabled(res.json.data.autoMonitorEnabled);
    }
    setLoadFailed(!(res.ok && res.json.data));
  }, [token, id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Posting rules come from the rules list so each one carries its hashtags.
  const loadRules = useCallback(async () => {
    if (!token || !id) return;
    const [ruleList, accountList] = await Promise.all([
      apiRequest<RouteRule[]>('/api/v1/routes', { token }),
      apiRequest<SocialAccount[]>('/api/v1/social-accounts', { token }),
    ]);
    if (ruleList.ok && ruleList.json.data) setRules(ruleList.json.data.filter((r) => r.creatorId === id));
    if (accountList.ok && accountList.json.data) setAccounts(accountList.json.data);
  }, [token, id]);

  useEffect(() => {
    void loadRules();
  }, [loadRules]);

  const creatorRules = rules ?? creator?.routes ?? [];
  const ruleAccountIds = new Set(creatorRules.map((r) => r.socialAccountId));

  useEffect(() => {
    if (!token) return;
    void apiRequest<EditingStyleList>('/api/v1/editing-styles', { token }).then((res) => {
      if (res.ok && res.json.data) setStyles([...res.json.data.custom, ...res.json.data.builtIn]);
    });
  }, [token]);

  async function saveChanges(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !id || saving) return;
    setSaving(true);
    const res = await apiRequest<{ requeuedVideos?: number }>(`/api/v1/creators/${id}`, {
      method: 'PATCH',
      token,
      body: {
        displayName,
        channelUrl: channelUrl.trim(),
        spokenLanguage,
        editingStyleId: editingStyleId || null,
        requiredTopics: topics.split(',').map((s) => s.trim()).filter(Boolean),
        bannedKeywords: banned.split(',').map((s) => s.trim()).filter(Boolean),
        disallowLogos,
        autoMonitorEnabled,
      },
    });
    if (res.ok) {
      await load();
      const requeued = res.json.data?.requeuedVideos ?? 0;
      notify(requeued
        ? `Creator settings updated. ${requeued} skipped ${requeued === 1 ? 'video is' : 'videos are'} being checked again under the new rules.`
        : 'Creator settings updated.', 'success');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not save creator settings.', 'error');
    }
    setSaving(false);
  }

  /** Check the channel now instead of waiting for the next scheduled scan. */
  async function checkChannel() {
    if (!token || !id) return;
    setChecking(true);
    const res = await apiRequest<{ unavailableChannels: string[]; detectedVideos: unknown[] }>('/api/v1/monitor/scan', {
      method: 'POST', token, body: { creatorId: id },
    });
    setChecking(false);
    await load();
    if (!res.ok || !res.json.data) notify(typeof res.json.error === 'string' ? res.json.error : 'Could not check the channel. Try again.', 'error');
    else if (res.json.data.unavailableChannels.length) notify('The channel could not be read. Check its URL.', 'error');
    else notify(`Channel checked: ${res.json.data.detectedVideos.length} new recording(s).`, 'success');
  }

  async function handleDelete() {
    if (!token || !id || deleting) return;
    setDeleting(true);
    const res = await apiRequest(`/api/v1/creators/${id}`, { method: 'DELETE', token });
    if (res.ok) {
      notify('Creator deleted.', 'success');
      router.push('/creators');
      return;
    }
    setDeleting(false);
    notify(typeof res.json.error === 'string' ? res.json.error : 'Could not delete this creator. Only workspace owners and admins can delete creators.', 'error');
  }

  return (
    <AppShell
      title={creator ? `${creator.displayName} (@${creator.handle})` : 'Creator'}
      subtitle={creator ? `${PLATFORM_LABELS[creator.platform] ?? humanize(creator.platform)} • ${creator.channelUrl}` : undefined}
      breadcrumb={[{ label: 'Creators', href: '/creators' }]}
      actions={
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" asChild>
            <Link href={`/clips/new/creator/${id}`}>Browse videos</Link>
          </Button>
          {!confirmDelete ? (
            <Button size="sm" variant="outline" onClick={() => setConfirmDelete(true)}>
              <Trash2 className="mr-1.5 h-3.5 w-3.5 text-destructive" /> Delete
            </Button>
          ) : (
            <Button size="sm" variant="destructive" disabled={deleting} onClick={handleDelete}>
              {deleting ? 'Deleting…' : 'Delete creator'}
            </Button>
          )}
        </div>
      }
    >
      {creator && (
        <div className="mb-6 flex items-center gap-4 rounded-lg border border-border bg-card p-4">
          <ProfilePhoto src={creator.avatarUrl} name={creator.displayName} size={56} />
          <div className="min-w-0">
            <div className="font-display text-base font-semibold">{creator.displayName}</div>
            <a href={creator.channelUrl} target="_blank" rel="noreferrer"
              className="mt-0.5 inline-flex max-w-full items-center gap-1.5 truncate text-xs text-muted-foreground hover:text-primary">
              <PlatformIcon platform={creator.platform} /> @{creator.handle}
            </a>
          </div>
        </div>
      )}
      {loadFailed && (
        <div role="alert" className="mb-4 flex items-center gap-3 text-sm">
          <span>Could not load this creator.</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {!creator ? (
        !loadFailed && <p role="status" className="text-xs text-muted-foreground">Loading creator…</p>
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          <form
            onSubmit={saveChanges}
            className="lg:col-span-5 rounded-lg border border-border bg-card p-5 space-y-4"
          >
            <h2 className="font-display text-sm font-semibold">Channel &amp; clip rules</h2>
            {creator.sourceAccessError && (
              <div role="alert" className="flex items-start justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs">
                <span>{creator.sourceAccessError}</span>
                <Button type="button" size="sm" variant="outline" disabled={checking} onClick={() => void checkChannel()}>
                  {checking ? 'Checking...' : 'Retry'}
                </Button>
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="creator-edit-display-name">Display name</Label>
              <Input id="creator-edit-display-name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="creator-edit-channel-url">Channel URL</Label>
              <Input id="creator-edit-channel-url" type="url" value={channelUrl} onChange={(e) => setChannelUrl(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="creator-edit-language">Spoken language</Label>
              <Select
                id="creator-edit-language"
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={spokenLanguage}
                onChange={(e) => setSpokenLanguage(e.target.value)}
              >
                <option value="auto">Detect automatically</option>
                <option value="en">English</option>
                <option value="ne">Nepali (नेपाली)</option>
                <option value="hi">Hindi (हिन्दी)</option>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="creator-style">Editing style</Label>
              <Select
                id="creator-style"
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={editingStyleId}
                onChange={(e) => setEditingStyleId(e.target.value)}
              >
                <option value="">Workspace default</option>
                {styles.map((style) => <option key={style.id} value={style.id}>{style.name}</option>)}
              </Select>
              <p className="text-xs text-muted-foreground">Used for this creator&apos;s new clips. Clips already made keep their look.</p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="creator-edit-topics">Required topics</Label>
              <Input id="creator-edit-topics" value={topics} onChange={(e) => setTopics(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="creator-edit-banned">Banned words</Label>
              <Input id="creator-edit-banned" value={banned} onChange={(e) => setBanned(e.target.value)} />
            </div>
            <div className="flex items-center justify-between pt-1">
              <Label htmlFor="disallow-logos">Keep logos out of clips</Label>
              <Switch id="disallow-logos" checked={disallowLogos} onCheckedChange={setDisallowLogos} />
            </div>
            <div className="flex items-center justify-between pt-1">
              <Label htmlFor="auto-monitor">Watch channel for new videos</Label>
              <Switch id="auto-monitor" checked={autoMonitorEnabled} onCheckedChange={setAutoMonitorEnabled} />
            </div>
            <Button type="submit" size="sm" disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</Button>
          </form>

          <div className="lg:col-span-7 space-y-6">
            <div className="rounded-lg border border-border bg-card p-5 space-y-3">
              <h2 className="font-display text-sm font-semibold">Where clips are posted ({creatorRules.length})</h2>
              {creatorRules.length === 0 && (
                <p className="text-xs text-muted-foreground">This creator&apos;s clips are not set to post to any account yet.</p>
              )}
              <PostingRuleEditor
                rules={creatorRules}
                ruleLabel={(r) => {
                  const account = r.socialAccount ?? accounts?.find((a) => a.id === r.socialAccountId);
                  return account ? `${account.accountHandle} (${humanize(account.platform)})` : 'Account';
                }}
                options={(accounts ?? []).filter((a) => !ruleAccountIds.has(a.id))
                  .map((a) => ({ id: a.id, label: `${a.accountHandle} (${humanize(a.platform)})` }))}
                addLabel="Add account"
                pair={(socialAccountId) => ({ creatorId: id, socialAccountId })}
                empty={accounts === null ? null : (
                  <Link href="/social-accounts" className="text-xs text-primary hover:underline">Connect a social account</Link>
                )}
                onChanged={async () => { await Promise.all([loadRules(), load()]); }}
              />
            </div>

            <div className="rounded-lg border border-border bg-card p-5 space-y-3">
              <h2 className="font-display text-sm font-semibold">Recent Clips ({creator.clips.length})</h2>
              {creator.clips.length === 0 ? (
                <p className="text-xs text-muted-foreground">No clips made for this creator yet.</p>
              ) : (
                <div className="divide-y divide-border border-t border-border">
                  {creator.clips.map((c) => (
                    <Link
                      key={c.id}
                      href={`/clips/${c.id}`}
                      className="flex items-center justify-between py-2.5 text-xs hover:text-primary"
                    >
                      <span className="font-medium">{c.title}</span>
                      <Badge variant="outline" className="text-[11px]">
                        {c.complianceScore}/100 • {humanize(c.approvalStatus)}
                      </Badge>
                    </Link>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
