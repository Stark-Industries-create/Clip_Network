'use client';

import React, { useEffect, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronDown, Link2, Loader2, PlayCircle, Rows2, Type, Upload, Volume2, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { upgradeHref } from '@/lib/upgrade';
import { readReplay, useReadAhead } from '@/lib/replay-preview';
import { CHANNEL_RIGHTS_NOTE, isFileLink } from '@/lib/upload-recording';
import { StyleLine, StylePicker } from '@/components/styles/StylePicker';
import { DEFAULT_PILLS, creatorDefaultsFromPills, pillsForStyle, runStyleFromPills, type StylePills } from '@/lib/run-style';
import type { EditingStyle } from '@/lib/editing-style';
import { cn } from '@/lib/utils';
import { parseChannelLink, type ParsedLink } from '@/lib/channel-link';
import { CreatorSetupPanel, type SetupCreator } from '@/components/CreatorSetupPanel';
import { CLIP_LINK_MESSAGE, isShortClipLink, pastedVideo } from '@/components/home/stream-links';
import { capturePendingLinkFromUrl, PENDING_LINK_KEY } from '@/lib/pending-link';


type Pill = { key: keyof StylePills; label: string; hint: string; icon: LucideIcon };

const STYLE_PILLS: Pill[] = [
  { key: 'wordPop', label: 'Word-pop captions', hint: 'Big captions that pop in word by word. Off: clean, minimal captions.', icon: Type },
  { key: 'facecamSplit', label: 'Split gameplay and facecam', hint: 'For gameplay with a facecam. Talk and podcasts always fill the frame with the speaker.', icon: Rows2 },
  { key: 'autoSfx', label: 'Sound effects', hint: 'Adds sound effects on the big moments.', icon: Volume2 },
];

// Shared chip shape, so toggles, the locked chip and the quick triggers line up at the same height.
// The small text links under the input: underline on hover, a visible ring on keyboard focus.
const TEXT_TRIGGER = 'inline-flex items-center gap-1 rounded-md px-1.5 py-1 font-medium text-foreground/90 underline-offset-4 transition-colors duration-150 ease-out hover:text-foreground hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none';
const CHIP = 'inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors duration-150 ease-out focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none';

/**
 * The home page's one-click start: paste a replay or a channel and clips start right away in the style the
 * pills pick. A replay longer than the plan clips in one go asks which part first (/replays/new); a channel is
 * watched with that style as its defaults.
 *
 * `onTrySample` is optional: when the page has sample projects to show, it adds a "Try a sample project"
 * trigger that hands control back to the page (the dashboard scrolls to its demo row).
 */
export function HeroPasteBar({ onAdded, onTrySample, quiet = false, compact = false }: {
  onAdded?: () => void; onTrySample?: () => void;
  /** Outline the submit button: the page has a more urgent lime action (Home with clips waiting for review). */
  quiet?: boolean;
  /** One line for the style instead of the row of examples: the workspace already has its own videos and clips to show. */
  compact?: boolean;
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
  const [styleId, setStyleId] = useState('');
  const [pills, setPills] = useState<StylePills>(DEFAULT_PILLS);
  // A look nobody touched is not sent, so a channel already in the workspace keeps its own.
  const [touched, setTouched] = useState(false);
  const [adding, setAdding] = useState(false);
  const [opening, startOpening] = useTransition();
  const busy = adding || opening;
  // The next page is fetched as soon as there is a link, so the press opens it at once.
  const hasLink = Boolean(link.trim());
  useEffect(() => { if (hasLink) router.prefetch('/replays/new'); }, [hasLink, router]);
  // So is what the page will show: title, length and what it costs. Reading a video spends nothing.
  useReadAhead(link, token);
  const [error, setError] = useState('');
  const [overLimit, setOverLimit] = useState(false);
  const [added, setAdded] = useState<SetupCreator | null>(null);
  // The new channel's setup opens under the styles, often below the screen: bring it into view.
  const setup = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (added) setup.current?.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [added]);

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
    const query = new URLSearchParams({ url });
    if (touched || styleId) query.set('style', JSON.stringify(runStyleFromPills(pills, styleId)));
    if (token && !isFileLink(url)) void readReplay(url, token).catch(() => undefined);
    startOpening(() => router.push(`/replays/new?${query.toString()}`));
  }

  async function watchChannel(parsed: Extract<ParsedLink, { kind: 'channel' }>) {
    const created = await apiRequest<SetupCreator>('/api/v1/creators', {
      method: 'POST', token,
      body: {
        handle: parsed.handle, displayName: parsed.handle, platform: parsed.platform, channelUrl: parsed.channelUrl,
        ...creatorDefaultsFromPills(pills),
        ...(styleId ? { editingStyleId: styleId } : {}),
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
      clipReplay(url);
      return;
    }
    if (parsed.kind === 'unknown') {
      fail('Paste a Twitch, Kick or YouTube channel or replay link.');
      return;
    }
    fail('');
    setAdding(true);
    try {
      if (parsed.kind === 'recording') clipReplay(url);
      else await watchChannel(parsed);
    } finally {
      setAdding(false);
    }
  }

  function toggle(key: keyof StylePills) {
    setTouched(true);
    setPills((p) => ({ ...p, [key]: !p[key] }));
  }

  function pickStyle(id: string, style?: EditingStyle) {
    setStyleId(id);
    setPills((p) => (style ? pillsForStyle(p, style) : { ...DEFAULT_PILLS }));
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
      className={cn('relative isolate overflow-hidden rounded-xl border border-border bg-card px-5 sm:px-10', compact ? 'py-6 sm:py-8' : 'py-8 sm:py-10')}>
        <h2 id="hero-paste-title" className="text-balance text-center font-display text-2xl font-bold leading-tight tracking-[-0.02em] sm:text-[28px]">
          Get clips from a video or channel
        </h2>
        <div className="mx-auto mt-6 max-w-2xl">

        {/* The link drop: a single pill on wider screens, stacked on phones so the button never squeezes the input. */}
        <form
          onSubmit={(e) => void start(e)}
          className="flex flex-col gap-2 rounded-lg border border-input bg-background p-2 transition-colors duration-150 ease-out has-[input:focus-visible]:border-foreground has-[input:focus-visible]:ring-1 has-[input:focus-visible]:ring-foreground motion-reduce:transition-none sm:flex-row sm:items-center sm:p-1.5"
        >
          <label htmlFor="hero-paste-link" className="sr-only">Replay or channel link</label>
          <div className="relative min-w-0 flex-1">
            <Link2 className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input
              id="hero-paste-link" value={link} autoComplete="off" spellCheck={false}
              onChange={(e) => { setLink(e.target.value); fail(''); }}
              // A pasted video opens its setup at once; nothing is spent before "Get clips" there.
              onPaste={(e) => {
                const video = !busy && token && !link.trim() ? pastedVideo(e.clipboardData.getData('text')) : null;
                if (!video) return;
                e.preventDefault();
                setLink(video);
                fail('');
                clipReplay(video);
              }}
              placeholder="Paste a Twitch, Kick or YouTube link"
              aria-describedby={error ? 'hero-paste-error' : undefined}
              aria-invalid={error ? true : undefined}
              className="h-12 w-full rounded-md bg-transparent pl-11 pr-3 text-sm text-foreground outline-none placeholder:text-muted-foreground sm:text-[15px]"
            />
          </div>
          <Button
            type="submit" disabled={busy || !link.trim()} variant={quiet ? 'outline' : 'default'}
            className="h-12 shrink-0 rounded-md px-7 text-sm font-semibold"
          >
            {busy
              ? <><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> {adding ? 'Adding…' : 'Opening…'}</>
              : parseChannelLink(link.trim()).kind === 'channel' ? 'Add channel' : 'Get clips'}
          </Button>
        </form>
        {!error && parseChannelLink(link.trim()).kind === 'channel' && <p className="mt-2 px-1 text-xs text-muted-foreground">{CHANNEL_RIGHTS_NOTE}</p>}
        {error && (
          <p id="hero-paste-error" role="alert" className="mt-2 px-1 text-xs text-destructive">
            {error}
            {overLimit && <> <Link href={upgradeHref(workspace?.planTier)} className="whitespace-nowrap font-medium text-primary underline underline-offset-2">Upgrade</Link></>}
          </p>
        )}

        {/* Other ways in, as one quiet line of text: a file instead of a link, or a finished sample first. */}
        <p className="mt-3 flex flex-wrap items-center justify-center gap-x-1 gap-y-1 text-xs text-muted-foreground">
          <span>or</span>
          <Link href={styleId ? '/sources?upload=1&style=' + encodeURIComponent(styleId) : '/sources?upload=1'} className={TEXT_TRIGGER}>
            <Upload className="h-3.5 w-3.5" aria-hidden /> Upload a video
          </Link>
          {onTrySample && (<>
            <span aria-hidden>·</span>
            <button type="button" onClick={onTrySample} className={TEXT_TRIGGER}>
              <PlayCircle className="h-3.5 w-3.5" aria-hidden /> Try a sample project
            </button>
          </>)}
        </p>

        </div>
        {compact ? <StyleLine value={styleId} onChange={pickStyle} className="mt-3" /> : (
        <div className="mx-auto mt-6 max-w-3xl">
          <StylePicker value={styleId} onChange={pickStyle} />
          <details className="group mt-2">
            <summary className="mx-auto flex min-h-10 w-fit cursor-pointer list-none items-center gap-2 rounded-md text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
              <ChevronDown aria-hidden className="h-4 w-4 -rotate-90 transition-transform group-open:rotate-0 motion-reduce:transition-none" />
              More options
            </summary>
            <div role="group" aria-label="Look details" className="flex flex-wrap items-center gap-2 pb-1 pt-1">
              {/* A picked style brings its own captions. */}
              {STYLE_PILLS.filter((pill) => !styleId || pill.key !== 'wordPop').map(renderPill)}
            </div>
          </details>
        </div>)}
      {added && <div ref={setup} className="scroll-mt-20"><CreatorSetupPanel key={added.id} creator={added} onDone={() => { setAdded(null); onAdded?.(); }} /></div>}
    </section>
  );
}
