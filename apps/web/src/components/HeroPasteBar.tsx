'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check, Link2, Loader2, Lock, Sparkles, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { upgradeHref } from '@/lib/upgrade';
import { DEFAULT_PILLS, creatorDefaultsFromPills, runStyleFromPills, type StylePills } from '@/lib/run-style';
import { cn } from '@/lib/utils';
import { parseChannelLink, type ParsedLink } from '@/components/QuickStart';
import { CreatorSetupPanel, type SetupCreator } from '@/components/CreatorSetupPanel';

type Segment = { startSec: number; endSec: number };
type ReplayStarted = { videoId: string; creatorId: string };

const PILLS: { key: keyof StylePills; label: string; hint: string }[] = [
  { key: 'wordPop', label: 'Word-Pop Captions', hint: 'Big captions that pop in word by word. Off: clean, minimal captions.' },
  { key: 'facecamSplit', label: 'Facecam Split', hint: 'Facecam on top, gameplay below. Off: one centred 9:16 crop.' },
  { key: 'autoSfx', label: 'Auto SFX', hint: 'Adds sound effects on the big moments.' },
];

/**
 * The home page's one-click start: paste a replay or a channel and clips start right away in the style the
 * pills pick. A replay longer than the plan clips in one go starts from its first part; a channel is
 * watched with that style as its defaults.
 */
export function HeroPasteBar({ onAdded }: { onAdded?: () => void }) {
  const { token, notify, workspace } = useAuth();
  const router = useRouter();
  const [link, setLink] = useState('');
  const [pills, setPills] = useState<StylePills>(DEFAULT_PILLS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [overLimit, setOverLimit] = useState(false);
  const [added, setAdded] = useState<SetupCreator | null>(null);

  function fail(message: string, limit = false) {
    setError(message);
    setOverLimit(limit);
  }

  async function clipReplay(url: string) {
    const style = runStyleFromPills(pills);
    const send = (segment?: Segment) => apiRequest<ReplayStarted>('/api/v1/replays', {
      method: 'POST', token, body: { url, style, ...(segment ? { segment } : {}) },
    });
    let res = await send();
    // Longer than the plan clips at once: start with the part the API suggests so it stays one click.
    const suggested = (res.json.data as { suggestedSegment?: Segment } | undefined)?.suggestedSegment;
    if (res.json.errorCode === 'NEEDS_SEGMENT' && suggested) {
      res = await send(suggested);
      if (res.ok) {
        notify('This replay is longer than your plan clips at once, so its first part is being clipped.', 'info',
          { label: 'Upgrade', href: upgradeHref(workspace?.planTier) });
      }
    }
    if (res.ok && res.json.data) {
      router.push(`/replays/${res.json.data.videoId}`);
      return;
    }
    fail(typeof res.json.error === 'string' ? res.json.error : 'Could not start clipping. Try again.', res.status === 402);
  }

  async function watchChannel(parsed: Extract<ParsedLink, { kind: 'channel' }>) {
    const created = await apiRequest<SetupCreator>('/api/v1/creators', {
      method: 'POST', token,
      body: {
        handle: parsed.handle, displayName: parsed.handle, platform: parsed.platform, channelUrl: parsed.channelUrl,
        ...creatorDefaultsFromPills(pills),
      },
    });
    if (created.status === 409 && created.json.data) {
      notify(`${created.json.data.displayName} is already being watched.`, 'info');
      setLink('');
      return;
    }
    if (!created.ok || !created.json.data) {
      fail(typeof created.json.error === 'string' ? created.json.error : 'Could not add this channel. Check the link and try again.', created.status === 402);
      return;
    }
    const c = created.json.data;
    // Look at the channel now instead of waiting for the next scheduled check.
    void apiRequest('/api/v1/monitor/scan', { method: 'POST', token, body: { creatorId: c.id } }).catch(() => undefined);
    notify(`Watching ${c.displayName}. Their newest broadcast is being clipped; new ones are clipped automatically.`, 'success');
    setLink('');
    setAdded({
      id: c.id, displayName: c.displayName, editingStyleId: c.editingStyleId ?? null,
      defaultLayout: c.defaultLayout ?? runStyleFromPills(pills).layout,
      clipLengthPreset: c.clipLengthPreset ?? null, enableSfx: c.enableSfx ?? pills.autoSfx,
    });
    onAdded?.();
  }

  async function start(event: React.FormEvent) {
    event.preventDefault();
    const url = link.trim();
    if (!token || busy || !url) return;
    const parsed = parseChannelLink(url);
    if (parsed.kind === 'unknown') {
      fail('Paste a YouTube, Twitch or Kick link: a replay (twitch.tv/videos/…, youtube.com/watch?v=…) or a channel (twitch.tv/name).');
      return;
    }
    fail('');
    setBusy(true);
    try {
      if (parsed.kind === 'recording') await clipReplay(url);
      else await watchChannel(parsed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="hero-paste-title" className="rounded-2xl border border-border bg-card px-4 py-8 sm:px-8 sm:py-10">
      <div className="mx-auto max-w-2xl text-center">
        <h2 id="hero-paste-title" className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">
          Turn a stream into clips
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Paste one replay to clip it now, or a channel to clip its newest broadcast and every new one.
        </p>
        <form onSubmit={(e) => void start(e)} className="mt-6 flex flex-col gap-2 sm:flex-row">
          <label htmlFor="hero-paste-link" className="sr-only">Replay or channel link</label>
          <div className="relative flex-1">
            <Link2 className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input
              id="hero-paste-link" value={link} autoComplete="off" spellCheck={false}
              onChange={(e) => { setLink(e.target.value); fail(''); }}
              placeholder="Paste a YouTube, Twitch, or Kick replay or channel link…"
              aria-describedby={error ? 'hero-paste-error' : undefined}
              className="h-12 w-full rounded-lg border border-border bg-background pl-10 pr-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary"
            />
          </div>
          <Button type="submit" className="h-12 px-6 text-sm font-semibold" disabled={busy || !link.trim()}>
            {busy
              ? <><Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> Starting…</>
              : <><Sparkles className="mr-1.5 h-4 w-4" /> Get clips in 1 click</>}
          </Button>
        </form>
        {error && (
          <p id="hero-paste-error" role="alert" className="mt-2 text-left text-xs text-destructive">
            {error}
            {overLimit && <> <Link href={upgradeHref(workspace?.planTier)} className="whitespace-nowrap font-medium text-primary underline underline-offset-2">Upgrade</Link></>}
          </p>
        )}
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <Link href="/sources" className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border px-3 text-xs font-medium hover:bg-secondary">
            <Upload className="h-3.5 w-3.5" aria-hidden /> Upload MP4
          </Link>
          <span className="mx-1 hidden h-4 w-px bg-border sm:inline-block" aria-hidden />
          {PILLS.map((pill) => {
            const on = pills[pill.key];
            return (
              <button
                key={pill.key} type="button" aria-pressed={on} title={pill.hint}
                onClick={() => setPills((p) => ({ ...p, [pill.key]: !p[pill.key] }))}
                className={cn(
                  'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors',
                  on ? 'border-primary/60 bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:bg-secondary',
                )}
              >
                {on && <Check className="h-3.5 w-3.5" aria-hidden />} {pill.label}
              </button>
            );
          })}
          <span
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-primary/60 bg-primary/10 px-3 text-xs font-medium"
            title="Every clip is checked against your brand rules before it can post. Always on."
          >
            <Lock className="h-3.5 w-3.5" aria-hidden /> Brand Check
          </span>
        </div>
      </div>
      {added && <CreatorSetupPanel key={added.id} creator={added} onDone={() => { setAdded(null); router.push('/livestreams'); }} />}
    </section>
  );
}
