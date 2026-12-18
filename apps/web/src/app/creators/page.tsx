'use client';

import { LookPicture } from '@/components/styles/LookPicture';
import { SplitBar } from '@/components/ui/viz';
import { pillsFromRunStyle, type RunStyle } from '@/lib/run-style';
import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ChevronRight, Plus, Scissors, Search, Users } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { PlatformIcon, ProfilePhoto } from '@/components/ui/profile-photo';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { parseChannelLink } from '@/lib/channel-link';
import { upgradeHref } from '@/lib/upgrade';
import { apiRequest, type Creator } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { Select } from '@/components/ui/select';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';
import { PageStack, Panel, Section } from '@/components/ui/section';

const PLATFORM_LABELS: Record<string, string> = { ALL: 'All', TWITCH: 'Twitch', YOUTUBE: 'YouTube', KICK: 'Kick' };
const HANDLE_PATTERN = /^@?[A-Za-z0-9_.-]{2,60}$/;
const HANDLE_HINT = 'Paste the channel link, or type its name without spaces.';
const RECORDING_HINT = 'This is a link to one recording. Paste the channel link here, or paste this one on Home.';

export default function CreatorsPage() {
  const { token, notify, workspace } = useAuth();
  const [creators, setCreators] = useState<Creator[]>([]);
  const [search, setSearch] = useState('');
  const [platformFilter, setPlatformFilter] = useState('ALL');
  const [showAdd, setShowAdd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [retrying, setRetrying] = useState<string | null>(null);
  const [handleError, setHandleError] = useState<string | null>(null);

  const [handle, setHandle] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [platform, setPlatform] = useState<'TWITCH' | 'YOUTUBE' | 'KICK'>('TWITCH');
  const [requiredTopics, setRequiredTopics] = useState('');
  const [bannedKeywords, setBannedKeywords] = useState('');
  const [spokenLanguage, setSpokenLanguage] = useState('auto');

  const load = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<Creator[]>('/api/v1/creators', { token });
    // The workspace's "Uploads" holder is not a channel: uploaded videos are on Recordings.
    if (res.ok && res.json.data) setCreators(res.json.data.filter((creator) => creator.platform !== 'UPLOAD'));
    setLoadState(res.ok && res.json.data ? 'ready' : 'error');
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  // A pasted link says which channel and platform it is, so nothing else has to be filled in.
  const link = parseChannelLink(handle);
  const pasted = link.kind === 'channel' ? link : null;

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!token || busy) return;
    if (!pasted && !HANDLE_PATTERN.test(handle.trim())) {
      setHandleError(link.kind === 'recording' ? RECORDING_HINT : HANDLE_HINT);
      return;
    }
    setHandleError(null);
    const cleanHandle = pasted?.handle ?? handle.trim().replace(/^@/, '');
    const onPlatform = pasted?.platform ?? platform;
    setBusy(true);
    const res = await apiRequest('/api/v1/creators', {
      method: 'POST',
      token,
      body: {
        handle: cleanHandle,
        displayName: displayName.trim() || cleanHandle,
        platform: onPlatform,
        channelUrl: pasted?.channelUrl ?? {
          TWITCH: `https://www.twitch.tv/${encodeURIComponent(cleanHandle)}`,
          YOUTUBE: `https://www.youtube.com/@${encodeURIComponent(cleanHandle)}/streams`,
          KICK: `https://kick.com/${encodeURIComponent(cleanHandle)}`,
        }[onPlatform],
        tags: [cleanHandle],
        requiredTopics: requiredTopics.split(',').map((s) => s.trim()).filter(Boolean),
        bannedKeywords: bannedKeywords.split(',').map((s) => s.trim()).filter(Boolean),
        disallowLogos: true,
        enableSfx: true,
        spokenLanguage,
      },
    });
    setBusy(false);
    if (res.ok) {
      setHandle('');
      setDisplayName('');
      setShowAdd(false);
      await load();
      notify('Creator added to workspace.', 'success');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not add creator.', 'error',
        res.status === 402 ? { label: 'Upgrade', href: upgradeHref(workspace?.planTier) } : undefined);
    }
  }

  async function retryChannel(creatorId: string) {
    if (!token || retrying) return;
    setRetrying(creatorId);
    const res = await apiRequest<{ unavailableChannels: string[]; detectedVideos: unknown[] }>('/api/v1/monitor/scan', {
      method: 'POST', token, body: { creatorId },
    });
    await load();
    setRetrying(null);
    if (!res.ok || !res.json.data) notify(typeof res.json.error === 'string' ? res.json.error : 'Could not check the channel. Try again.', 'error');
    else if (res.json.data.unavailableChannels.length) notify('The channel could not be read. Open it to fix its link.', 'error');
    else notify(`Channel checked: ${res.json.data.detectedVideos.length} new recording(s).`, 'success');
  }

  /** Turns the whole automatic pipeline for one creator on or off: channel checks, clipping and auto-posting. */
  async function toggleMonitoring(creator: Creator, enabled: boolean) {
    if (!token) return;
    setCreators((list) => list.map((c) => (c.id === creator.id ? { ...c, autoMonitorEnabled: enabled, ...(enabled ? { watchNewRecordings: true } : {}) } : c)));
    // A creator added from one pasted replay is not watched yet: turning it on starts watching from now.
    const res = enabled && creator.watchNewRecordings === false
      ? await apiRequest(`/api/v1/creators/${creator.id}/watch`, { method: 'POST', token, body: { enabled: true } })
      : await apiRequest(`/api/v1/creators/${creator.id}`, { method: 'PATCH', token, body: { autoMonitorEnabled: enabled } });
    if (res.ok) {
      notify(enabled
        ? `${creator.displayName}: watching the channel and clipping new videos.`
        : `${creator.displayName}: paused. No channel checks, clipping or auto-posting until you turn it back on.`, 'info');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not change automatic clipping.', 'error');
    }
    await load();
  }

  const filtered = creators.filter((c) => {
    const matchPlatform = platformFilter === 'ALL' || c.platform === platformFilter;
    const q = search.trim().toLowerCase();
    const matchSearch =
      !q || c.displayName.toLowerCase().includes(q) || c.handle.toLowerCase().includes(q);
    return matchPlatform && matchSearch;
  });

  const platformCount = (p: string) => (p === 'ALL' ? creators.length : creators.filter((c) => c.platform === p).length);
  const failingCount = creators.filter((c) => c.autoMonitorEnabled && c.watchNewRecordings !== false && c.sourceAccessError).length;

  return (
    <AppShell
      title="Creators"
      subtitle="The Twitch, YouTube and Kick channels we make clips from."
      actions={
        // The form has its own button while it is open.
        !showAdd && (
          <Button onClick={() => setShowAdd(true)}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" /> Add creator
          </Button>
        )
      }
    >
      <PageStack>
        {showAdd && (
          <Panel title="Add a creator">
            <form
              id="add-creator-form"
              onSubmit={onCreate}
              className="space-y-4"
            >
              <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_12rem]">
                <div className="space-y-1">
                  <Label htmlFor="creator-handle">Channel link or name</Label>
                  <Input
                    id="creator-handle"
                    required
                    autoFocus
                    placeholder="twitch.tv/lacy"
                    value={handle}
                    aria-invalid={handleError ? true : undefined}
                    aria-describedby={handleError ? 'creator-handle-error' : undefined}
                    onChange={(e) => { setHandle(e.target.value); if (handleError) setHandleError(null); }}
                  />
                  {handleError && <p id="creator-handle-error" className="text-xs text-destructive">{handleError}</p>}
                </div>
                <div className="space-y-1">
                  <Label htmlFor="creator-platform">Platform</Label>
                  <Select
                    id="creator-platform"
                    className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                    value={pasted?.platform ?? platform}
                    disabled={Boolean(pasted)}
                    onChange={(e) => setPlatform(e.target.value as 'TWITCH' | 'YOUTUBE' | 'KICK')}
                  >
                    <option value="TWITCH">Twitch</option>
                    <option value="YOUTUBE">YouTube</option>
                    <option value="KICK">Kick</option>
                  </Select>
                </div>
              </div>
              <details className="group rounded-lg bg-background/40">
                <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                  <ChevronRight className="h-3.5 w-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none group-open:rotate-90" aria-hidden="true" />
                  More options
                  <span className="font-normal">· display name, topics, banned words, language</span>
                </summary>
                <div className="grid gap-4 border-t border-border p-3 md:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="creator-display-name">Display name</Label>
                    <Input id="creator-display-name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
                    <p className="text-xs text-muted-foreground">Leave blank to use the channel name.</p>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="creator-spoken-language">Spoken language</Label>
                    <Select
                      id="creator-spoken-language"
                      className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                      value={spokenLanguage}
                      onChange={(e) => setSpokenLanguage(e.target.value)}
                    >
                      <option value="auto">Detect automatically</option>
                      <option value="en">English</option>
                      <option value="ne">Nepali (नेपाली)</option>
                      <option value="hi">Hindi (हिन्दी)</option>
                    </Select>
                    <p className="text-xs text-muted-foreground">Setting it avoids misdetection on short or mixed-language clips.</p>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="creator-required-topics">Required topics (comma-separated)</Label>
                    <Input id="creator-required-topics" value={requiredTopics} onChange={(e) => setRequiredTopics(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="creator-banned-keywords">Banned words (comma-separated)</Label>
                    <Input id="creator-banned-keywords" value={bannedKeywords} onChange={(e) => setBannedKeywords(e.target.value)} />
                  </div>
                </div>
              </details>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setShowAdd(false)}>Cancel</Button>
                <Button type="submit" disabled={busy}>{busy ? 'Adding…' : 'Add creator'}</Button>
              </div>
            </form>
          </Panel>
        )}

        <Section id="creators" title="Creators" count={loadState === 'ready' ? creators.length : undefined}>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-64">
              <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input
                placeholder="Search creators"
                aria-label="Search creators"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-9 pl-9 text-xs"
              />
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by platform">
              {['ALL', 'TWITCH', 'YOUTUBE', 'KICK'].map((p) => (
                <Button
                  key={p}
                  size="sm"
                  variant={platformFilter === p ? 'selected' : 'outline'}
                  aria-pressed={platformFilter === p}
                  onClick={() => setPlatformFilter(p)}
                  className="h-8 text-xs"
                >
                  {PLATFORM_LABELS[p]}
                  {loadState === 'ready' && <span className="ml-1.5 tabular-nums opacity-70">{platformCount(p)}</span>}
                </Button>
              ))}
            </div>
            {failingCount > 0 && (
              <span className="text-xs text-destructive sm:ml-auto">
                {failingCount} {failingCount === 1 ? 'channel' : 'channels'} could not be checked
              </span>
            )}
          </div>

          {loadState === 'ready' && creators.length > 0 && (
            <SplitBar label="Automatic clipping across your channels" parts={[
              { key: 'on', label: 'Watching', value: creators.filter((c) => c.autoMonitorEnabled && c.watchNewRecordings !== false && !c.sourceAccessError).length, tone: 'success' },
              { key: 'failing', label: 'Check failed', value: failingCount, tone: 'danger' },
              { key: 'replays', label: 'Pasted replays only', value: creators.filter((c) => c.autoMonitorEnabled && c.watchNewRecordings === false).length, tone: 'soft' },
              { key: 'paused', label: 'Paused', value: creators.filter((c) => !c.autoMonitorEnabled).length, tone: 'faint' },
            ]} />
          )}

          {loadState === 'error' && (
            <div role="alert" className="flex items-center gap-3 text-sm">
              <span>Could not load your creators.</span>
              <Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
            </div>
          )}

          {filtered.length === 0 ? loadState === 'loading' ? (
            <SkeletonRegion label="Loading creators" className="divide-y divide-border rounded-xl border border-border surface">
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="flex items-center gap-3 p-4">
                  <Skeleton className="h-9 w-9 rounded-full" />
                  <div className="flex-1 space-y-2"><Skeleton className="h-4 w-40" /><Skeleton className="h-3 w-24" /></div>
                </div>
              ))}
            </SkeletonRegion>
          ) : loadState === 'ready' && (
            creators.length ? (
              <EmptyState
                compact
                icon={Search}
                title="No creators match your filter"
                description="Try another name or platform."
                action={{ label: 'Clear filters', onClick: () => { setSearch(''); setPlatformFilter('ALL'); } }}
                secondary={{ label: 'Add creator', icon: Plus, onClick: () => setShowAdd(true) }}
              />
            ) : (
              <EmptyState
                icon={Users}
                title="No creators yet"
                description="Add a Twitch, YouTube or Kick channel and we start making clips from its streams."
                action={{ label: 'Add creator', icon: Plus, onClick: () => setShowAdd(true) }}
              />
            )
          ) : (
            <div className="overflow-hidden rounded-xl border border-border surface">
              <table className="w-full table-fixed text-left text-xs">
                <thead className="border-b border-border text-xs font-mono text-muted-foreground">
                  <tr>
                    <th scope="col" className="p-3.5 font-medium">Creator</th>
                    <th scope="col" className="hidden p-3.5 font-medium lg:table-cell">Clip rules</th>
                    <th scope="col" className="hidden w-48 p-3.5 font-medium xl:table-cell">Defaults</th>
                    <th scope="col" className="w-[45%] p-3.5 font-medium sm:w-64">Auto clipping</th>
                    <th scope="col" className="w-16 p-3.5 sm:w-44"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filtered.map((c) => {
                    const failing = c.autoMonitorEnabled && c.watchNewRecordings !== false && Boolean(c.sourceAccessError);
                    return (
                      <tr key={c.id} className={`transition-colors duration-150 ease-out motion-reduce:transition-none hover:bg-secondary/30 ${failing ? 'bg-destructive/[0.04]' : ''}`}>
                        <td className="p-3.5">
                          <Link href={`/creators/${c.id}`} className="group flex min-w-0 items-center gap-3 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                            <ProfilePhoto src={c.avatarUrl} name={c.displayName} size={36} />
                            <div className="min-w-0">
                              <div className="truncate font-medium text-foreground group-hover:text-primary">{c.displayName}</div>
                              <div className="flex min-w-0 items-center gap-1 text-muted-foreground">
                                <PlatformIcon platform={c.platform} className="h-3 w-3 shrink-0" />
                                <span className="truncate">
                                  <span className="hidden sm:inline">{PLATFORM_LABELS[c.platform] ?? humanize(c.platform)} · </span>@{c.handle}
                                </span>
                              </div>
                            </div>
                          </Link>
                        </td>
                        <td className="hidden p-3.5 text-muted-foreground lg:table-cell">
                          <div className="truncate" title={c.requiredTopics.join(', ') || undefined}>Topics: {c.requiredTopics.join(', ') || 'Any'}</div>
                          <div className="truncate" title={c.bannedKeywords.join(', ') || undefined}>Banned: {c.bannedKeywords.join(', ') || 'None'}</div>
                        </td>
                        <td className="hidden p-3.5 text-xs text-muted-foreground xl:table-cell">
                          <span className="flex items-center gap-2.5">
                            <LookPicture className="w-7 shrink-0" pills={pillsFromRunStyle({ captionStyle: c.defaultCaptionStyle, layout: c.defaultLayout, enableSfx: c.enableSfx } as RunStyle)} />
                            <span>{humanize(c.defaultCaptionStyle)} · {c.enableSfx ? 'Sound effects on' : 'Sound effects off'}</span>
                          </span>
                        </td>
                        <td className="p-3.5">
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                            <Switch
                              checked={c.autoMonitorEnabled && c.watchNewRecordings !== false}
                              aria-label={`Automatic clipping for ${c.displayName}`}
                              onCheckedChange={(v) => void toggleMonitoring(c, v)}
                            />
                            {!c.autoMonitorEnabled ? (
                              <span className="text-muted-foreground">Paused</span>
                            ) : c.watchNewRecordings === false ? (
                              <span className="text-muted-foreground">Off: pasted replays only</span>
                            ) : c.sourceAccessError ? (
                              <span className="flex flex-wrap items-center gap-2">
                                <span className="text-destructive" title={c.sourceAccessError}>Channel check failed</span>
                                <Button size="sm" variant="outline" className="h-7" disabled={retrying !== null} onClick={() => void retryChannel(c.id)}>
                                  {retrying === c.id ? 'Checking…' : 'Try again'}
                                </Button>
                              </span>
                            ) : (
                              <span className="text-muted-foreground">{c.lastPolledAt ? 'On' : 'On, first check soon'}</span>
                            )}
                          </div>
                        </td>
                        <td className="p-3.5 text-right">
                          <Button size="sm" variant="outline" asChild className="h-8 px-2 sm:px-3">
                            <Link href={`/clips/new/creator/${c.id}`} aria-label={`Browse videos from ${c.displayName}`}>
                              <Scissors className="h-3.5 w-3.5 sm:mr-1.5" aria-hidden="true" />
                              <span className="hidden sm:inline">Browse videos</span>
                            </Link>
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      </PageStack>
    </AppShell>
  );
}
