'use client';

import { capturePendingLinkFromUrl, PENDING_LINK_KEY } from '@/lib/pending-link';
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Link2, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { upgradeHref } from '@/lib/upgrade';
import { CreatorSetupPanel, type SetupCreator } from '@/components/CreatorSetupPanel';
import { friendlyError } from '@/lib/humanize';

type Platform = 'TWITCH' | 'YOUTUBE' | 'KICK';
export type ParsedLink =
  | { kind: 'channel'; platform: Platform; handle: string; channelUrl: string }
  | { kind: 'recording'; platform: Platform }
  | { kind: 'unknown' };

const RESERVED_TWITCH = new Set(['videos', 'directory', 'settings', 'p', 'search', 'downloads', 'jobs', 'turbo', 'subscriptions', 'inventory', 'wallet']);

/** Reads a pasted Twitch, YouTube or Kick link: a channel to watch, a single recording, or neither. */
export function parseChannelLink(raw: string): ParsedLink {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  } catch {
    return { kind: 'unknown' };
  }
  const host = url.hostname.toLowerCase().replace(/^(www\.|m\.)/, '');
  const parts = url.pathname.split('/').filter(Boolean);
  if (host === 'twitch.tv') {
    if (parts[0] === 'videos' || parts[1] === 'clip' || (parts[1] === 'videos' && parts[2])) return { kind: 'recording', platform: 'TWITCH' };
    const name = parts[0]?.toLowerCase();
    if (name && /^[a-z0-9_]{3,25}$/.test(name) && !RESERVED_TWITCH.has(name)) {
      return { kind: 'channel', platform: 'TWITCH', handle: name, channelUrl: `https://www.twitch.tv/${name}` };
    }
  }
  if (host === 'kick.com') {
    if (parts[1] === 'videos' || parts[1] === 'clips') return { kind: 'recording', platform: 'KICK' };
    const name = parts[0]?.toLowerCase();
    if (name && /^[a-z0-9_-]{3,30}$/.test(name)) return { kind: 'channel', platform: 'KICK', handle: name, channelUrl: `https://kick.com/${name}` };
  }
  if (host === 'youtube.com' || host === 'youtu.be') {
    if (host === 'youtu.be' || parts[0] === 'watch' || parts[0] === 'live' || parts[0] === 'shorts') return { kind: 'recording', platform: 'YOUTUBE' };
    if (parts[0]?.startsWith('@') && /^@[\w.-]{3,30}$/.test(parts[0])) {
      return { kind: 'channel', platform: 'YOUTUBE', handle: parts[0].slice(1), channelUrl: `https://www.youtube.com/${parts[0]}` };
    }
    if (parts[0] === 'channel' && parts[1] && /^UC[\w-]{20,}$/.test(parts[1])) {
      return { kind: 'channel', platform: 'YOUTUBE', handle: parts[1], channelUrl: `https://www.youtube.com/channel/${parts[1]}` };
    }
  }
  return { kind: 'unknown' };
}

const HINTS: Record<ParsedLink['kind'], string> = {
  channel: '',
  recording: 'That is a single recording. Paste the channel link instead (for example twitch.tv/name): Clip Network finds its recordings, and you can clip any of them from Livestreams.',
  unknown: 'Paste a Twitch, YouTube or Kick channel link, for example twitch.tv/name, youtube.com/@name or kick.com/name.',
};

/**
 * The fastest start: paste a channel link, and the creator is tagged, its channel scanned and the newest
 * broadcast queued for clips. Their clips then post to every account their posting rules name.
 */
export function QuickStart({ onAdded }: { onAdded?: () => void }) {
  const { token, notify, workspace, user } = useAuth();
  const router = useRouter();
  const [link, setLink] = useState('');
  // A channel pasted on the home page before signing up waits here, ready to start. Until the first run is
  // done it is left for the onboarding page, where the dashboard is about to send the person.
  useEffect(() => {
    if (!user?.onboardingCompleted) return;
    capturePendingLinkFromUrl();
    try {
      const pending = window.sessionStorage.getItem(PENDING_LINK_KEY);
      if (pending) {
        setLink(pending);
        window.sessionStorage.removeItem(PENDING_LINK_KEY);
      }
    } catch { /* storage blocked: the box stays empty */ }
  }, [user?.onboardingCompleted]);
  const [hint, setHint] = useState('');
  // The creator limit refused the channel: the hint gets an upgrade link.
  const [overLimit, setOverLimit] = useState(false);
  const [busy, setBusy] = useState(false);
  // The creator just added: its newest broadcast is scanned while its clip settings are chosen below.
  const [added, setAdded] = useState<SetupCreator | null>(null);

  async function start(event: React.FormEvent) {
    event.preventDefault();
    if (!token || busy || !link.trim()) return;
    const parsed = parseChannelLink(link);
    // A single replay is clipped on its own page: paste, pick a part if needed, watch its best clip.
    if (parsed.kind === 'recording') { router.push(`/replays/new?url=${encodeURIComponent(link.trim())}`); return; }
    if (parsed.kind !== 'channel') { setHint(HINTS[parsed.kind]); return; }
    setHint('');
    setOverLimit(false);
    setBusy(true);
    try {
      const created = await apiRequest<SetupCreator>('/api/v1/creators', {
        method: 'POST', token, body: { handle: parsed.handle, displayName: parsed.handle, platform: parsed.platform, channelUrl: parsed.channelUrl },
      });
      // Already in the workspace: say so and carry on, the channel is being watched either way.
      if (created.status === 409 && created.json.data) {
        notify(`${created.json.data.displayName} is already being watched.`, 'info');
        setLink('');
        return;
      }
      if (!created.ok || !created.json.data) {
        setOverLimit(created.status === 402);
        throw new Error(typeof created.json.error === 'string' ? created.json.error : 'Could not add this channel. Check the link and try again.');
      }
      // Look at the channel now instead of waiting for the next scheduled check.
      void apiRequest('/api/v1/monitor/scan', { method: 'POST', token, body: { creatorId: created.json.data.id } }).catch(() => undefined);
      notify(`Watching ${created.json.data.displayName}. Their newest broadcast is being clipped; new broadcasts are clipped automatically.`, 'success');
      setLink('');
      const c = created.json.data;
      setAdded({
        id: c.id, displayName: c.displayName, editingStyleId: c.editingStyleId ?? null,
        defaultLayout: c.defaultLayout ?? 'SPLIT_FACECAM_BOTTOM', clipLengthPreset: c.clipLengthPreset ?? null, enableSfx: c.enableSfx ?? true,
      });
      onAdded?.();
    } catch (error) {
      setHint(friendlyError(error instanceof Error ? error.message : '', 'Could not add this channel. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="quick-start-title" className="rounded-xl border border-border bg-card p-5">
      <h2 id="quick-start-title" className="flex items-center gap-2 font-display text-base font-semibold">
        Clip a creator
      </h2>
      <p className="mt-1 text-xs text-muted-foreground">Paste a channel link to clip its newest broadcast and every new one after it, or paste one replay link to clip just that recording.</p>
      <form onSubmit={(e) => void start(e)} className="mt-3 flex flex-col gap-2 sm:flex-row">
        <label htmlFor="quick-start-link" className="sr-only">Channel link</label>
        <div className="relative flex-1">
          <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input id="quick-start-link" value={link} onChange={(e) => { setLink(e.target.value); setHint(''); }}
            placeholder="A channel (twitch.tv/name) or one replay (twitch.tv/videos/…)" autoComplete="off" spellCheck={false}
            aria-describedby={hint ? 'quick-start-hint' : undefined}
            className="h-11 w-full rounded-md border border-border bg-background pl-9 pr-3 text-sm outline-hidden focus-visible:ring-2 focus-visible:ring-primary" />
        </div>
        <Button type="submit" className="h-11 px-5" disabled={busy || !link.trim()}>
          {busy ? <><Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> Adding…</> : 'Start clipping'}
        </Button>
      </form>
      {hint && (
        <p id="quick-start-hint" role="alert" className="mt-2 text-xs text-muted-foreground">
          {hint}
          {overLimit && <> <Link href={upgradeHref(workspace?.planTier)} className="whitespace-nowrap font-medium text-primary underline underline-offset-2">Upgrade</Link></>}
        </p>
      )}
      {added && <CreatorSetupPanel key={added.id} creator={added} onDone={() => { setAdded(null); router.push('/livestreams'); }} />}
    </section>
  );
}
