'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ChevronRight, ExternalLink, Scissors, Trash2 } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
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
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';
import { PageStack, Section } from '@/components/ui/section';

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
  const [clipShorts, setClipShorts] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [clearing, setClearing] = useState(false);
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
      // "Watch channel" is on only when new videos are really looked for: a creator added from one pasted replay
      // is not watched until someone switches it on, so the switch must not show it as on.
      setAutoMonitorEnabled(res.json.data.autoMonitorEnabled && res.json.data.watchNewRecordings !== false);
      setClipShorts(res.json.data.clipShorts === true);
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
    const wasWatching = Boolean(creator?.autoMonitorEnabled && creator.watchNewRecordings !== false);
    if (autoMonitorEnabled && !wasWatching) {
      // Switching watching on starts from now, the same as on the creators list.
      const watch = await apiRequest(`/api/v1/creators/${id}/watch`, { method: 'POST', token, body: { enabled: true } });
      if (!watch.ok) {
        notify(typeof watch.json.error === 'string' ? watch.json.error : 'Could not start watching this channel.', 'error');
        setSaving(false);
        return;
      }
    }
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
        // Only a switch turned off pauses the channel; leaving it as it was changes nothing.
        ...(!autoMonitorEnabled && wasWatching ? { autoMonitorEnabled: false } : {}),
        clipShorts,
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
    else if (res.json.data.unavailableChannels.length) notify('The channel could not be read. Check its link.', 'error');
    else notify(`Channel checked: ${res.json.data.detectedVideos.length} new recording(s).`, 'success');
  }

  /** Takes every recording of this creator that is waiting to be clipped out of the queue. */
  async function handleClearQueue() {
    if (!token || !id || clearing) return;
    setClearing(true);
    const res = await apiRequest<{ skipped: number; running: number }>(`/api/v1/creators/${id}/clear-queue`, { method: 'POST', token });
    setClearing(false);
    if (!res.ok || !res.json.data) {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not clear the queue. Try again.', 'error');
      return;
    }
    const { skipped, running } = res.json.data;
    notify(`${skipped ? `${skipped} recording${skipped === 1 ? '' : 's'} taken out of the queue.` : 'Nothing was waiting in the queue.'}${
      running ? ` ${running} being checked right now will finish.` : ''}`, 'success');
    await load();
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
      title={creator ? creator.displayName : 'Creator'}
      subtitle={creator ? `${PLATFORM_LABELS[creator.platform] ?? humanize(creator.platform)} · @${creator.handle}` : undefined}
      breadcrumb={[{ label: 'Create' }, { label: 'Creators', href: '/creators' }]}
      actions={
        <Button asChild>
          <Link href={`/clips/new/creator/${id}`}>
            <Scissors className="mr-1.5 h-4 w-4" aria-hidden="true" /> Browse videos
          </Link>
        </Button>
      }
    >
      {loadFailed && (
        <div role="alert" className="mb-4 flex items-center gap-3 text-sm">
          <span>Could not load this creator.</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {!creator ? (
        !loadFailed && (
          <SkeletonRegion label="Loading creator" className="space-y-10">
            <Skeleton className="h-16 w-full rounded-xl" />
            <div className="grid gap-x-6 gap-y-10 lg:grid-cols-12">
              <div className="space-y-10 lg:col-span-7">
                <div className="space-y-4"><Skeleton className="h-6 w-48" /><Skeleton className="h-10 w-full" /></div>
                <div className="space-y-4"><Skeleton className="h-6 w-40" /><Skeleton className="h-40 w-full rounded-xl" /></div>
              </div>
              <div className="space-y-4 lg:col-span-5"><Skeleton className="h-6 w-40" /><Skeleton className="h-96 w-full rounded-xl" /></div>
            </div>
          </SkeletonRegion>
        )
      ) : (
        <PageStack>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-border surface px-4 py-3">
            <ProfilePhoto src={creator.avatarUrl} name={creator.displayName} size={40} />
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <a href={creator.channelUrl} target="_blank" rel="noreferrer"
                className="inline-flex max-w-full items-center gap-1.5 truncate rounded hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <PlatformIcon platform={creator.platform} /> Open channel <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
              <span aria-hidden="true">·</span>
              <span>{!creator.autoMonitorEnabled ? 'Auto clipping paused' : creator.watchNewRecordings === false ? 'Pasted replays only' : 'Auto clipping on'}</span>
              <span aria-hidden="true">·</span>
              <span>Posts to {creatorRules.length} {creatorRules.length === 1 ? 'account' : 'accounts'}</span>
              <span aria-hidden="true">·</span>
              <span>{creator.clips.length} recent {creator.clips.length === 1 ? 'clip' : 'clips'}</span>
            </div>
            {creator.sourceAccessError && (
              <div role="alert" className="flex basis-full flex-wrap items-center justify-between gap-3 rounded-lg bg-destructive/10 p-3 text-xs">
                <span><span className="font-medium text-destructive">Channel check failed.</span> {creator.sourceAccessError}</span>
                <Button type="button" size="sm" variant="outline" disabled={checking} onClick={() => void checkChannel()}>
                  {checking ? 'Checking…' : 'Retry'}
                </Button>
              </div>
            )}
          </div>

          <div className="grid gap-x-6 gap-y-10 lg:grid-cols-12">
            <div className="min-w-0 space-y-10 lg:col-span-7">
              <Section id="creator-posting" title="Where clips are posted" count={creatorRules.length}>
                {creatorRules.length === 0 && (
                  <p className="text-xs text-warning">Clips from this creator are not posted anywhere yet. Add an account below.</p>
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
              </Section>

              <Section id="creator-clips" title="Recent clips" count={creator.clips.length}>
                {creator.clips.length === 0 ? (
                  <EmptyState
                    compact
                    icon={Scissors}
                    title="No clips yet"
                    description="Pick one of this creator's videos and we cut it into clips."
                    action={{ label: 'Browse videos', icon: Scissors, href: `/clips/new/creator/${id}` }}
                  />
                ) : (
                  <div className="divide-y divide-border overflow-hidden rounded-xl border border-border surface px-4">
                    {creator.clips.map((c) => (
                      <Link
                        key={c.id}
                        href={`/clips/${c.id}`}
                        className="flex items-center justify-between gap-3 rounded py-2.5 text-xs transition-colors duration-150 ease-out hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
                      >
                        <span className="truncate font-medium">{c.title}</span>
                        <Badge variant="outline" className="shrink-0 text-xs">
                          {c.complianceScore}/100 · {humanize(c.approvalStatus)}
                        </Badge>
                      </Link>
                    ))}
                  </div>
                )}
              </Section>
            </div>

            <Section id="creator-settings" title="Channel settings" className="min-w-0 lg:col-span-5">
              <form
                onSubmit={saveChanges}
                className="space-y-4 rounded-xl border border-border surface p-5"
                aria-labelledby="creator-settings-title"
              >
                <div className="space-y-1">
                  <Label htmlFor="creator-edit-display-name">Display name</Label>
                  <Input id="creator-edit-display-name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="creator-edit-channel-url">Channel link</Label>
                  <Input id="creator-edit-channel-url" type="url" value={channelUrl} onChange={(e) => setChannelUrl(e.target.value)} />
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
                  <p className="text-xs text-muted-foreground">Used for new clips. Clips already made keep their look.</p>
                </div>
                <div className="flex items-center justify-between pt-1">
                  <Label htmlFor="auto-monitor">Watch channel for new videos</Label>
                  <Switch id="auto-monitor" checked={autoMonitorEnabled} onCheckedChange={setAutoMonitorEnabled} />
                </div>
                {autoMonitorEnabled && <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="clip-shorts">Clip Shorts too</Label>
                    <Switch id="clip-shorts" checked={clipShorts} onCheckedChange={setClipShorts} />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {clipShorts ? 'New Shorts from this channel are clipped like any other video. Each clip counts toward your plan.'
                      : 'Videos under 3 minutes are skipped. Use "Find moments" on one to clip it.'}
                  </p>
                </div>}
                <details className="group rounded-lg bg-background/40">
                  <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                    <ChevronRight className="h-3.5 w-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none group-open:rotate-90" aria-hidden="true" />
                    Clip rules
                    <span className="font-normal">· language, topics, banned words, logos</span>
                  </summary>
                  <div className="space-y-4 border-t border-border p-3">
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
                      <Label htmlFor="creator-edit-topics">Required topics</Label>
                      <Input id="creator-edit-topics" value={topics} onChange={(e) => setTopics(e.target.value)} />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="creator-edit-banned">Banned words</Label>
                      <Input id="creator-edit-banned" value={banned} onChange={(e) => setBanned(e.target.value)} />
                    </div>
                    <div className="flex items-center justify-between">
                      <Label htmlFor="disallow-logos">Keep logos out of clips</Label>
                      <Switch id="disallow-logos" checked={disallowLogos} onCheckedChange={setDisallowLogos} />
                    </div>
                  </div>
                </details>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
                  <span className="flex items-center gap-2">
                    <Button type="submit" size="sm" disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</Button>
                    <Button type="button" size="sm" variant="outline" disabled={clearing} onClick={() => void handleClearQueue()}
                      title="Stop clipping this creator's waiting recordings. Find moments on a recording puts it back.">
                      {clearing ? 'Clearing…' : 'Clear queue'}
                    </Button>
                  </span>
                  {!confirmDelete ? (
                    <Button type="button" size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setConfirmDelete(true)}>
                      <Trash2 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> Delete creator
                    </Button>
                  ) : (
                    <span className="flex items-center gap-2">
                      <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>Cancel</Button>
                      <Button type="button" size="sm" variant="destructive" disabled={deleting} onClick={handleDelete}>
                        {deleting ? 'Deleting…' : 'Confirm delete'}
                      </Button>
                    </span>
                  )}
                </div>
              </form>
            </Section>
          </div>
        </PageStack>
      )}
    </AppShell>
  );
}
