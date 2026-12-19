'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronDown, Link2, Loader2, PlayCircle, Rows2, Type, Upload, Volume2, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { upgradeHref } from '@/lib/upgrade';
import { isFileLink } from '@/lib/upload-recording';
import { LookCard } from '@/components/styles/LookPicture';
import { DEFAULT_PILLS, RECIPES, creatorDefaultsFromPills, recipeFor, runStyleFromPills, type StylePills } from '@/lib/run-style';
import { cn } from '@/lib/utils';
import { parseChannelLink, type ParsedLink } from '@/lib/channel-link';
import { CreatorSetupPanel, type SetupCreator } from '@/components/CreatorSetupPanel';
import { CLIP_LINK_MESSAGE, isShortClipLink } from '@/components/home/stream-links';
import { capturePendingLinkFromUrl, PENDING_LINK_KEY } from '@/lib/pending-link';


type Pill = { key: keyof StylePills; label: string; hint: string; icon: LucideIcon };

const STYLE_PILLS: Pill[] = [
  { key: 'wordPop', label: 'Word-pop captions', hint: 'Big captions that pop in word by word. Off: clean, minimal captions.', icon: Type },
  { key: 'facecamSplit', label: 'Facecam split', hint: 'Facecam on top, gameplay below. Off: one centred 9:16 crop.', icon: Rows2 },
  { key: 'autoSfx', label: 'Sound effects', hint: 'Adds sound effects on the big moments.', icon: Volume2 },
];

// Shared chip shape, so toggles, the locked chip and the quick triggers line up at the same height.
// The small text links under the input: underline on hover, a visible ring on keyboard focus.
const TEXT_TRIGGER = 'inline-flex items-center gap-1 rounded-md px-1.5 py-1 font-medium text-foreground/90 underline-offset-4 transition-colors duration-150 ease-out hover:text-foreground hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none';
const CHIP = 'inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors duration-150 ease-out focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none';

/**
 * The home page's one-click start: paste a replay or a channel and clips start right away in the style the
 * pills pick. A replay longer than the plan clips in one go asks which part first (/replays/new); a channel is
 * watched with that style as its defaults.
 *
 * `onTrySample` is optional: when the page has sample projects to show, it adds a "Try a sample project"
 * trigger that hands control back to the page (the dashboard scrolls to its demo row).
 */
export function HeroPasteBar({ onAdded, onTrySample, quiet = false }: {
  onAdded?: () => void; onTrySample?: () => void;
  /** Outline the submit button: the page has a more urgent lime action (Home with clips waiting for review). */
  quiet?: boolean;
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

  /**
   * A pasted video opens its setup step first, the way the person expects from other clippers: the title and
   * length, the part to clip, what it costs from the month's hours, and the look, then one "Get clips" press.
   * Nothing is spent before that press.
   */
  function clipReplay(url: string) {
    const style = runStyleFromPills(pills);
    router.push(`/replays/new?${new URLSearchParams({ url, style: JSON.stringify(style) }).toString()}`);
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
    notify(`Added ${c.displayName}. Finding moments in the newest video.`, 'success',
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
    // A video file on Google Drive, Dropbox or the web is fetched there.
    if (parsed.kind === 'unknown' && isFileLink(url)) {
      router.push(`/replays/new?url=${encodeURIComponent(url)}`);
      return;
    }
    if (parsed.kind === 'unknown') {
      fail('Paste a Twitch, Kick or YouTube channel or replay link.');
      return;
    }
    fail('');
    setBusy(true);
    try {
      if (parsed.kind === 'recording') clipReplay(url);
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
    <section aria-labelledby="hero-paste-title"
      className="relative isolate overflow-hidden rounded-2xl border border-border bg-card px-4 py-10 sm:px-8 sm:py-14">
        {/* A soft brand-lime light from above frames the stage; decoration only. */}
        <span aria-hidden className="pointer-events-none absolute inset-x-0 -top-44 -z-10 mx-auto h-88 max-w-3xl rounded-full bg-[radial-gradient(closest-side,hsl(var(--primary)/0.28),transparent)] dark:bg-[radial-gradient(closest-side,hsl(var(--primary)/0.16),transparent)]" />
        <h2 id="hero-paste-title" className="text-balance text-center font-display text-2xl font-bold leading-tight sm:text-[32px]">
          Turn a stream into{' '}
          {/* The brand lime as a marker stroke under the key word: readable on light and dark, unlike lime type. */}
          <span className="relative z-0 whitespace-nowrap">
            <span aria-hidden className="absolute inset-x-[-0.08em] bottom-[0.06em] -z-10 h-[0.4em] rounded-sm bg-primary/80" />
            clips
          </span>
        </h2>
        <p className="mx-auto mt-2 max-w-xl text-center text-[15px] text-muted-foreground">
          Paste a Twitch, Kick or YouTube link. Clips come back captioned and ready to post.
        </p>
        <div className="mx-auto mt-6 max-w-2xl">

        {/* The link drop: a single pill on wider screens, stacked on phones so the button never squeezes the input. */}
        <form
          onSubmit={(e) => void start(e)}
          className="flex flex-col gap-2 rounded-2xl border border-input bg-background p-2 transition-colors duration-150 ease-out focus-within:border-primary focus-within:ring-4 focus-within:ring-primary/15 motion-reduce:transition-none sm:flex-row sm:items-center sm:rounded-full sm:p-1.5"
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
              className="h-12 w-full rounded-full bg-transparent pl-11 pr-3 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring sm:text-[15px]"
            />
          </div>
          <Button
            type="submit" disabled={busy || !link.trim()} variant={quiet ? 'outline' : 'default'}
            className="h-12 shrink-0 rounded-full px-7 text-sm font-semibold transition-all duration-150 ease-out hover:brightness-105 active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100"
          >
            {busy
              ? <><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> Starting…</>
              : 'Get clips'}
          </Button>
        </form>
        {error && (
          <p id="hero-paste-error" role="alert" className="mt-2 px-1 text-xs text-destructive">
            {error}
            {overLimit && <> <Link href={upgradeHref(workspace?.planTier)} className="whitespace-nowrap font-medium text-primary underline underline-offset-2">Upgrade</Link></>}
          </p>
        )}

        {/* Other ways in, as one quiet line of text: a file instead of a link, or a finished sample first. */}
        <p className="mt-3 flex flex-wrap items-center justify-center gap-x-1 gap-y-1 text-xs text-muted-foreground">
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

        {/* The look as pictures: each recipe shows its phone frame, so the choice is seen, not read. One-off
            changes stay folded under it. */}
        </div>
        <div className="mx-auto mt-6 max-w-3xl">
          <p className="mb-2 text-center text-xs text-muted-foreground">Pick the look</p>
          <div role="group" aria-label="What kind of video is it?" className="grid gap-2 sm:grid-cols-3">
            {RECIPES.map((recipe) => (
              <LookCard key={recipe.key} pills={recipe.pills} label={recipe.label} hint={recipe.hint}
                selected={recipeFor(pills) === recipe.key} onSelect={() => setPills({ ...recipe.pills })} />
            ))}
          </div>
          <details className="group mt-2">
            <summary className="mx-auto flex min-h-10 w-fit cursor-pointer list-none items-center gap-2 rounded-md text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
              <ChevronDown aria-hidden className="h-4 w-4 -rotate-90 transition-transform group-open:rotate-0 motion-reduce:transition-none" />
              Change one thing
            </summary>
            <div role="group" aria-label="Change one thing" className="flex flex-wrap items-center justify-center gap-2 pb-1 pt-1">
              {STYLE_PILLS.map(renderPill)}
            </div>
          </details>
        </div>
      {added && <CreatorSetupPanel key={added.id} creator={added} onDone={() => { setAdded(null); onAdded?.(); }} />}
    </section>
  );
}
