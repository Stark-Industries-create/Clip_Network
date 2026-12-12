'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Link2, Loader2, Lock, PlayCircle, Rows2, ShieldCheck, Sparkles, Type, Upload, Volume2, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { upgradeHref } from '@/lib/upgrade';
import { DEFAULT_PILLS, RECIPES, creatorDefaultsFromPills, recipeFor, runStyleFromPills, type StylePills } from '@/lib/run-style';
import { cn } from '@/lib/utils';
import { parseChannelLink, type ParsedLink } from '@/components/QuickStart';
import { CreatorSetupPanel, type SetupCreator } from '@/components/CreatorSetupPanel';
import { BrandLogo } from '@/components/home/BrandLogo';
import { CLIP_LINK_MESSAGE, isShortClipLink } from '@/components/home/stream-links';
import { capturePendingLinkFromUrl, PENDING_LINK_KEY } from '@/lib/pending-link';

type Segment = { startSec: number; endSec: number };
type ReplayStarted = { videoId: string; creatorId: string };

type Pill = { key: keyof StylePills; label: string; hint: string; icon: LucideIcon };

// Two short rows: how the clip looks, then what is added on top of it.
const LOOK_PILLS: Pill[] = [
  { key: 'wordPop', label: 'Word-Pop Captions', hint: 'Big captions that pop in word by word. Off: clean, minimal captions.', icon: Type },
  { key: 'facecamSplit', label: 'Facecam Split', hint: 'Facecam on top, gameplay below. Off: one centred 9:16 crop.', icon: Rows2 },
];
const EXTRA_PILLS: Pill[] = [
  { key: 'autoSfx', label: 'Auto SFX', hint: 'Adds sound effects on the big moments.', icon: Volume2 },
];

// Shared chip shape, so toggles, the locked chip and the quick triggers line up at the same height.
// The small text links under the input: underline on hover, a visible ring on keyboard focus.
const TEXT_TRIGGER = 'inline-flex items-center gap-1 rounded-md px-1.5 py-1 font-medium text-foreground/90 underline-offset-4 transition-colors duration-150 ease-out hover:text-foreground hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none';
const CHIP = 'inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors duration-150 ease-out focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none';

/**
 * The home page's one-click start: paste a replay or a channel and clips start right away in the style the
 * pills pick. A replay longer than the plan clips in one go starts from its first part; a channel is
 * watched with that style as its defaults.
 *
 * `onTrySample` is optional: when the page has sample projects to show, it adds a "Try a sample project"
 * trigger that hands control back to the page (the dashboard scrolls to its demo row).
 */
export function HeroPasteBar({ onAdded, onTrySample, aside, quiet = false }: {
  onAdded?: () => void; onTrySample?: () => void;
  /** Outline the submit button: the page has a more urgent lime action (Home with clips waiting for review). */
  quiet?: boolean;
  /** Shown beside the paste box on wide screens and under it on narrow ones (Home's latest clips). */
  aside?: React.ReactNode;
}) {
  const { token, notify, workspace, user } = useAuth();
  const router = useRouter();
  const [link, setLink] = useState('');
  // A link pasted on the public home page by someone already signed in arrives here (as ?link= or in session
  // storage). It fills the box, ready to start. Before the first run it is left for onboarding instead.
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
      notify(`${created.json.data.displayName} is already being watched.`, 'info',
        { label: 'Open channel', href: `/clips/new/creator/${created.json.data.id}` });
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
    notify(`Watching ${c.displayName}. Their videos are loading, and the best moments of the newest one are being found.`, 'success',
      { label: 'Open channel', href: `/clips/new/creator/${c.id}` });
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
    // Clips and Shorts are already short; the replay API turns them down, so say so before sending.
    if (isShortClipLink(url)) {
      fail(CLIP_LINK_MESSAGE);
      return;
    }
    const parsed = parseChannelLink(url);
    if (parsed.kind === 'unknown') {
      fail('Paste a Twitch, Kick or YouTube link: a channel (twitch.tv/name, kick.com/name) or a full replay (twitch.tv/videos/…, kick.com/name/videos/…).');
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

  function toggle(key: keyof StylePills) {
    setPills((p) => ({ ...p, [key]: !p[key] }));
  }

  // One toggle chip: bright neutral when on, quiet when off (lime stays for the paste button). aria-pressed carries the state for screen readers.
  function renderPill(pill: Pill) {
    const on = pills[pill.key];
    const Icon = pill.icon;
    return (
      <button
        key={pill.key} type="button" aria-pressed={on} title={pill.hint}
        onClick={() => toggle(pill.key)}
        className={cn(
          CHIP,
          on
            ? 'border-foreground/45 bg-foreground/[0.08] text-foreground'
            : 'border-border surface text-muted-foreground hover:border-foreground/25 hover:text-foreground',
        )}
      >
        <Icon className={cn('h-3.5 w-3.5', on ? 'text-foreground' : 'text-muted-foreground')} aria-hidden />
        {pill.label}
      </button>
    );
  }

  return (
    // The first thing on Home, under the page title: one link in, clips out. A section of the page rather than a
    // second poster headline, so the page keeps one title (docs/FRONTEND_REFERENCE.md section 13).
    <section aria-labelledby="hero-paste-title" className="relative isolate rounded-lg border border-border surface px-4 py-5 sm:px-6 sm:py-6">
      <div className={cn(aside && 'xl:flex xl:items-start xl:justify-between xl:gap-10')}>
      <div className="min-w-0 max-w-3xl flex-1">
        <p className="flex flex-wrap items-center gap-4 font-mono text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5"><BrandLogo brand="twitch" className="h-3.5 w-3.5 text-[#9146FF]" />Twitch</span>
          <span className="inline-flex items-center gap-1.5"><BrandLogo brand="youtube" className="h-3.5 w-3.5 text-[#FF0000]" />YouTube</span>
          <span className="inline-flex items-center gap-1.5"><BrandLogo brand="kick" className="h-3.5 w-3.5 text-[#53FC18] [:root:not(.dark)_&]:text-foreground" />Kick</span>
        </p>
        <h2 id="hero-paste-title" className="mt-3 font-display text-xl font-semibold leading-tight text-balance sm:text-2xl">
          Turn a stream into clips
        </h2>
        <p className="mt-1.5 max-w-xl text-sm text-muted-foreground text-pretty">
          Paste a Twitch, Kick or YouTube replay to clip it now, or a channel to clip its newest stream and every new one.
        </p>

        {/* The link drop: a single pill on wider screens, stacked on phones so the button never squeezes the input. */}
        <form
          onSubmit={(e) => void start(e)}
          className="mt-5 flex flex-col gap-2 rounded-lg border border-border bg-card p-2 transition-colors duration-150 ease-out focus-within:border-accent/60 motion-reduce:transition-none sm:flex-row sm:items-center sm:p-1.5"
        >
          <label htmlFor="hero-paste-link" className="sr-only">Replay or channel link</label>
          <div className="relative min-w-0 flex-1">
            <Link2 className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input
              id="hero-paste-link" value={link} autoComplete="off" spellCheck={false}
              onChange={(e) => { setLink(e.target.value); fail(''); }}
              placeholder="Paste a Twitch, Kick or YouTube channel or replay link"
              aria-describedby={error ? 'hero-paste-error' : undefined}
              aria-invalid={error ? true : undefined}
              className="h-12 w-full rounded-md bg-transparent pl-11 pr-3 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring sm:text-[15px]"
            />
          </div>
          <Button
            type="submit" disabled={busy || !link.trim()} variant={quiet ? 'outline' : 'default'}
            className="h-12 shrink-0 rounded-md px-6 text-sm font-semibold transition-all duration-150 ease-out hover:brightness-105 active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100"
          >
            {busy
              ? <><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> Starting…</>
              : <><Sparkles className="h-4 w-4" aria-hidden /> Get clips in 1 click</>}
          </Button>
        </form>
        {error && (
          <p id="hero-paste-error" role="alert" className="mt-2 px-1 text-xs text-destructive">
            {error}
            {overLimit && <> <Link href={upgradeHref(workspace?.planTier)} className="whitespace-nowrap font-medium text-primary underline underline-offset-2">Upgrade</Link></>}
          </p>
        )}

        {/* Other ways in, as one quiet line of text: a file instead of a link, or a finished sample first. */}
        <p className="mt-3 flex flex-wrap items-center gap-x-1 gap-y-1 text-xs text-muted-foreground">
          <span>or</span>
          <Link href="/sources?upload=1" className={TEXT_TRIGGER}>
            <Upload className="h-3.5 w-3.5" aria-hidden /> Upload a video
          </Link>
          {onTrySample && (<>
            <span aria-hidden>·</span>
            <button type="button" onClick={onTrySample} className={TEXT_TRIGGER}>
              <PlayCircle className="h-3.5 w-3.5" aria-hidden /> Try a sample project
            </button>
          </>)}
        </p>

        {/* Style for this run: a recipe sets the chips below in one tap; the chips are sent with the link as before. */}
        <div className="mt-5 space-y-2.5 border-t border-border pt-4">
          <div role="group" aria-label="Recipe" className="flex flex-wrap items-center gap-2">
            <span className="w-full font-mono text-xs text-muted-foreground sm:w-14">Recipe</span>
            {RECIPES.map((recipe) => {
              const on = recipeFor(pills) === recipe.key;
              return (
                <button key={recipe.key} type="button" aria-pressed={on} title={recipe.hint}
                  onClick={() => setPills({ ...recipe.pills })}
                  className={cn(CHIP, on
                    ? 'border-foreground/45 bg-foreground/[0.08] text-foreground'
                    : 'border-border surface text-muted-foreground hover:border-foreground/25 hover:text-foreground')}>
                  {recipe.label}
                </button>
              );
            })}
          </div>
          <div role="group" aria-label="Clip look" className="flex flex-wrap items-center gap-2">
            <span className="w-full font-mono text-xs text-muted-foreground sm:w-14">Look</span>
            {LOOK_PILLS.map(renderPill)}
          </div>
          <div role="group" aria-label="Extras" className="flex flex-wrap items-center gap-2">
            <span className="w-full font-mono text-xs text-muted-foreground sm:w-14">Extras</span>
            {EXTRA_PILLS.map(renderPill)}
            {/* Brand Check cannot be turned off, so it is a status chip rather than a toggle. */}
            <span
              className={cn(CHIP, 'border-foreground/45 bg-foreground/[0.08] text-foreground')}
              title="Every clip is checked against your brand rules before it can post. Always on."
            >
              <ShieldCheck className="h-3.5 w-3.5 text-foreground" aria-hidden /> Brand Check
              <Lock className="h-3 w-3 text-muted-foreground" aria-hidden />
              <span className="sr-only">(always on)</span>
            </span>
          </div>
        </div>
      </div>
      {aside && (
        <div className="mt-6 border-t border-border pt-5 xl:mt-0 xl:shrink-0 xl:border-l xl:border-t-0 xl:pl-8 xl:pt-0">{aside}</div>
      )}
      </div>
      {added && <CreatorSetupPanel key={added.id} creator={added} onDone={() => { setAdded(null); router.push('/livestreams'); }} />}
    </section>
  );
}
