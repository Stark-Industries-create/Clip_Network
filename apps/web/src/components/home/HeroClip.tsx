'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play, Volume2, VolumeX } from 'lucide-react';

const MOTION_KEY = 'clipnetwork.motion';
const MOTION_EVENT = 'clipnetwork:motion';

function motionPausedByVisitor() {
  try { return window.localStorage.getItem(MOTION_KEY) === 'paused'; } catch { return false; }
}

/**
 * Pause or resume everything that moves by itself on the public pages (clip wall, ticker, rotating headline,
 * autoplay videos). Remembered in this browser and marked on <html> so CSS animations stop too.
 */
export function setMotionPaused(paused: boolean) {
  try { window.localStorage.setItem(MOTION_KEY, paused ? 'paused' : 'playing'); } catch { /* optional */ }
  document.documentElement.toggleAttribute('data-motion-paused', paused);
  window.dispatchEvent(new Event(MOTION_EVENT));
}

/**
 * True when nothing should play by itself: the visitor asked their system for less motion, or pressed
 * "Pause motion" on the page.
 */
export function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => {
      const paused = motionPausedByVisitor();
      document.documentElement.toggleAttribute('data-motion-paused', paused);
      setReduced(query.matches || paused);
    };
    update();
    query.addEventListener('change', update);
    window.addEventListener(MOTION_EVENT, update);
    return () => {
      query.removeEventListener('change', update);
      window.removeEventListener(MOTION_EVENT, update);
    };
  }, []);
  return reduced;
}

/**
 * The control WCAG 2.2.2 asks for: moving content that runs longer than five seconds can be paused. Hidden for
 * visitors whose system already asks for less motion, since nothing moves for them.
 */
export function MotionToggle({ className = '' }: { className?: string }) {
  const [state, setState] = useState<'hidden' | 'playing' | 'paused'>('hidden');
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setState(query.matches ? 'hidden' : motionPausedByVisitor() ? 'paused' : 'playing');
    update();
    query.addEventListener('change', update);
    window.addEventListener(MOTION_EVENT, update);
    return () => {
      query.removeEventListener('change', update);
      window.removeEventListener(MOTION_EVENT, update);
    };
  }, []);
  if (state === 'hidden') return null;
  const paused = state === 'paused';
  return (
    <button
      type="button"
      onClick={() => setMotionPaused(!paused)}
      aria-pressed={paused}
      className={`inline-flex min-h-8 items-center gap-1.5 rounded-md border border-border bg-background/85 px-2.5 font-mono text-xs text-foreground backdrop-blur-sm transition-colors hover:bg-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background pointer-coarse:min-h-11 ${className}`}
    >
      {paused ? <Play className="h-3.5 w-3.5" aria-hidden /> : <Pause className="h-3.5 w-3.5" aria-hidden />}
      {paused ? 'Play motion' : 'Pause motion'}
    </button>
  );
}

/**
 * A real clip made by Clip Network, playing in a phone frame: muted and looping, with a sound toggle.
 * With reduced motion it shows the still frame and a play button instead.
 */
export function HeroClip() {
  const video = useRef<HTMLVideoElement>(null);
  const reduced = usePrefersReducedMotion();
  const [muted, setMuted] = useState(true);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (reduced) {
      element.pause();
    } else {
      // Browsers allow muted autoplay; if one refuses, the play button stays.
      void element.play().catch(() => undefined);
    }
  }, [reduced]);

  function toggleSound() {
    const element = video.current;
    if (!element) return;
    element.muted = !element.muted;
    setMuted(element.muted);
    if (element.paused) void element.play().catch(() => undefined);
  }

  return (
    <figure className="mx-auto w-full max-w-[300px]">
      <div className="relative aspect-[9/16] overflow-hidden rounded-xl border border-border bg-black">
        <video
          ref={video}
          className="h-full w-full object-cover"
          src="/media/hero.mp4"
          poster="/media/hero.jpg"
          muted
          loop
          playsInline
          preload={reduced ? 'none' : 'metadata'}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          aria-label="An example clip made by Clip Network: a NASA scientist on Voyager 1, with word-by-word captions"
        />
        {!playing && (
          <button
            type="button"
            onClick={() => void video.current?.play().catch(() => undefined)}
            className="absolute inset-0 flex items-center justify-center bg-black/20 transition-colors hover:bg-black/10"
            aria-label="Play the example clip"
          >
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white/90 text-black shadow-lg">
              <Play className="ml-0.5 h-6 w-6 fill-current" />
            </span>
          </button>
        )}
        <button
          type="button"
          onClick={toggleSound}
          className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm transition-colors hover:bg-black/80 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary"
          aria-label={muted ? 'Turn the sound on' : 'Turn the sound off'}
          aria-pressed={!muted}
        >
          {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
        </button>
      </div>
      <figcaption className="mt-3 text-center text-[11px] leading-relaxed text-muted-foreground">
        Made by Clip Network from a NASA mission update (public domain). NASA does not endorse Clip Network.
      </figcaption>
    </figure>
  );
}

/**
 * Clips behind the hero headline, on the right. Only use clips the business owns or has permission to show
 * (a creator's own footage on our homepage reads as an endorsement). Add a 9:16 .mp4 and a .jpg still of the
 * same name to public/media and list them here; each column scrolls through its own list.
 */
// Stock footage from Pexels (free for commercial use), cut to 5 s, 540x960, no sound.
const WALL_CLIPS: string[][] = [
  // Twelve different clips, none repeated across columns: podcasts, classes, talks, vlogs and a little gaming,
  // because people clip far more than streams. New clips from Pexels (free licence).
  ['/media/wall/podcast-duo', '/media/wall/gamer-cheer'],
  ['/media/wall/webinar-teacher', '/media/wall/travel-vlog'],
  ['/media/wall/talking-head', '/media/wall/podcast-host'],
  ['/media/wall/cooking-vlog', '/media/wall/gamer-headset'],
  ['/media/wall/keynote', '/media/wall/vlogger'],
  ['/media/wall/podcast-mic', '/media/wall/podcast-guest'],
];

/**
 * One observer for every wall tile: a tile decodes only while it is actually on screen. The columns slide,
 * so tiles come and go; at most the ones in view play instead of all of them.
 */
const tileListeners = new Map<Element, (onScreen: boolean) => void>();
let tileObserver: IntersectionObserver | null = null;
function watchTile(element: Element, listener: (onScreen: boolean) => void) {
  if (typeof IntersectionObserver === 'undefined') { listener(true); return () => undefined; }
  // A tile counts as on screen once a fifth of it shows: tiles peeking in at the edge of a column stay posters,
  // so they do not download a video nobody sees.
  tileObserver ??= new IntersectionObserver((entries) => {
    for (const entry of entries) tileListeners.get(entry.target)?.(entry.isIntersecting && entry.intersectionRatio >= 0.2);
  }, { threshold: [0, 0.2] });
  tileListeners.set(element, listener);
  tileObserver.observe(element);
  return () => { tileListeners.delete(element); tileObserver?.unobserve(element); };
}

function WallVideo({ src, play, order, still }: { src: string; play: boolean; order: number; still: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [onScreen, setOnScreen] = useState(false);

  useEffect(() => {
    const element = video.current;
    if (!element || still) return;
    return watchTile(element, setOnScreen);
  }, [still]);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (!play || !onScreen || still) { element.pause(); return; }
    // Starting several videos in the same frame stalls scrolling, so they start one after another.
    const start = window.setTimeout(() => { void element.play().catch(() => undefined); }, order * 90);
    return () => window.clearTimeout(start);
  }, [play, onScreen, still, order]);

  return (
    <video
      ref={video}
      className="aspect-[9/16] w-full rounded-lg object-cover"
      src={still ? undefined : `${src}.mp4`}
      poster={`${src}.jpg`}
      muted
      loop
      playsInline
      preload="none"
      tabIndex={-1}
    />
  );
}

/**
 * Whether the wall may load videos at all: not before the page has loaded and the browser is idle, so the wall
 * never competes with the page's own scripts, fonts and pictures, and never on a connection that asked to save
 * data or is 2G (the posters show instead). Read once per page view.
 */
function useWallVideosAllowed() {
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (connection?.saveData || /(^|-)2g$/.test(connection?.effectiveType ?? '')) return;
    let idle = 0;
    let timer = 0;
    const whenIdle = () => {
      if (typeof window.requestIdleCallback === 'function') idle = window.requestIdleCallback(() => setAllowed(true), { timeout: 2000 });
      else timer = window.setTimeout(() => setAllowed(true), 500);
    };
    if (document.readyState === 'complete') whenIdle();
    else window.addEventListener('load', whenIdle, { once: true });
    return () => {
      window.removeEventListener('load', whenIdle);
      if (idle) window.cancelIdleCallback(idle);
      window.clearTimeout(timer);
    };
  }, []);
  return allowed;
}

/** True on wide screens, where the two middle columns sit behind the headline and barely show. */
function useWide() {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(min-width: 1024px)');
    setWide(query.matches);
    const change = () => setWide(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return wide;
}

/** The posting status that cycles on the example card: where the clip went, and its views climbing. */
const POSTS = [
  { platform: 'TikTok', views: 48_200 },
  { platform: 'YouTube Shorts', views: 31_700 },
  { platform: 'Instagram Reels', views: 22_900 },
  { platform: 'X', views: 9_400 },
];

function compact(n: number) {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n);
}

/**
 * One floating card over the wall: "Posted to TikTok" then the view count rolling up, then the next
 * platform. The numbers are illustrative.
 */
function PostingCard({ reduced, paused }: { reduced: boolean; paused: boolean }) {
  const [index, setIndex] = useState(0);
  const [views, setViews] = useState(0);
  const post = POSTS[index];

  useEffect(() => {
    if (reduced) { setViews(post.views); return; }
    // Off screen the count stops: no re-render every frame while the visitor reads further down.
    if (paused) return;
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / 1800);
      setViews(Math.round(post.views * (1 - Math.pow(1 - t, 3))));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    const next = window.setTimeout(() => setIndex((i) => (i + 1) % POSTS.length), 3200);
    return () => { cancelAnimationFrame(frame); window.clearTimeout(next); };
  }, [index, post.views, reduced, paused]);

  return (
    <div className="w-56 rounded-lg border border-white/10 bg-black/80 p-3 text-white shadow-2xl backdrop-blur-md">
      <div className="flex items-center font-mono text-[10px]">
        <span className="flex items-center gap-1.5 text-[hsl(75_95%_52%)]">
          <span className="h-1.5 w-1.5 rounded-full bg-primary motion-safe:animate-pulse" /> Posted
        </span>
      </div>
      <div key={post.platform} className="mt-2 motion-safe:animate-[fade-up_300ms_ease-out]">
        <div className="text-sm font-semibold">{post.platform}</div>
        <div className="mt-1 flex items-baseline gap-1.5">
          <span className="font-display text-3xl font-extrabold tabular-nums [font-stretch:80%]">{compact(views)}</span>
          <span className="font-mono text-[11px] text-white/60">views</span>
        </div>
      </div>
      <div className="mt-2 flex gap-1">
        {POSTS.map((p, i) => (
          <span key={p.platform} className={`h-1 flex-1 rounded-full ${i <= index ? 'bg-primary' : 'bg-white/15'}`} />
        ))}
      </div>
    </div>
  );
}

/**
 * Decorative: columns of finished clips sliding past edge to edge, alternating direction, with the middle
 * faded towards the page colour so the centred headline reads on top. Three columns on phones, four on
 * tablets, six on wide screens. A posting card floats over them on wide screens. Videos pause when the
 * hero scrolls away; with reduced motion nothing moves and the stills show.
 */
export function HeroClipWall({ variant = 'hero' }: { variant?: 'hero' | 'page' | 'panel' | 'band' | 'backdrop' } = {}) {
  const reduced = usePrefersReducedMotion();
  const wide = useWide();
  const wall = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(true);
  // Videos wait until the wall has been in view for a moment: resuming them while the visitor is still
  // scrolling back up was what made the return to the hero stutter. The slide itself resumes at once.
  const [settled, setSettled] = useState(true);

  useEffect(() => {
    const element = wall.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    // A margin so the wall is already moving again by the time it scrolls back into view.
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: '300px 0px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) { setSettled(false); return; }
    const id = window.setTimeout(() => setSettled(true), 450);
    return () => window.clearTimeout(id);
  }, [visible]);

  const videosAllowed = useWallVideosAllowed();
  const play = visible && !reduced;
  const playVideos = play && settled && videosAllowed;
  // Behind the headline the page colour covers the middle columns, so on wide screens they show stills.
  const stillColumn = (i: number) => wide && (variant === 'hero' || variant === 'page') && (i === 2 || i === 3);
  const seconds = [38, 46, 42, 50, 40, 44];
  // The hero spreads six columns edge to edge; the sign-in panel has room for three; a page band uses all six, dimmer.
  const panel = variant === 'panel';
  const columns = panel ? WALL_CLIPS.slice(0, 3) : WALL_CLIPS;
  const shown = panel ? ['', '', ''] : ['', '', '', 'hidden sm:block', 'hidden lg:block', 'hidden lg:block'];
  const grid = panel ? 'grid-cols-3' : 'grid-cols-3 sm:grid-cols-4 lg:grid-cols-6';
  const strength = variant === 'hero' || variant === 'page' || variant === 'backdrop' ? 'opacity-100 dark:opacity-45' : 'opacity-60 dark:opacity-30';

  return (
    <div ref={wall} aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      <div className={`absolute inset-0 grid gap-3 px-3 ${grid} ${strength}`}>
        {columns.map((column, i) => (
          <div key={i} className={`overflow-hidden ${shown[i]}`}>
            {/* Paused, not removed, off screen: removing the animation snapped the columns back and restyled the whole wall on return. */}
            <div
              className={`flex flex-col gap-3 will-change-transform ${i % 2 ? 'animate-wall-down' : 'animate-wall-up'}`}
              style={{ animationDuration: `${seconds[i]}s`, animationPlayState: play ? 'running' : 'paused' }}
            >
              {[...column, ...column].map((src, j) => <WallVideo key={`${src}-${j}`} src={src} play={playVideos} still={stillColumn(i)} order={j * columns.length + i} />)}
            </div>
          </div>
        ))}
      </div>
      {/* The home hero and the page heroes after it share one look: clips clear at the sides, page colour behind the text. */}
      {(variant === 'hero' || variant === 'page') && (
        <>
          {/* Page colour in the middle behind the text, clips showing at the sides; fade into the nav and ticker */}
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_54%_62%_at_50%_52%,hsl(var(--background)/0.94)_0%,hsl(var(--background)/0.8)_55%,transparent_100%)] dark:bg-[radial-gradient(ellipse_55%_60%_at_50%_50%,hsl(var(--background)/0.75)_0%,hsl(var(--background)/0.45)_55%,transparent_100%)]" />
          <div className="absolute inset-0 bg-[linear-gradient(to_bottom,hsl(var(--background))_0%,transparent_16%,transparent_80%,hsl(var(--background))_100%)]" />
          {variant === 'hero' && (
            <div className="absolute bottom-[14%] right-[4%] hidden xl:block">
              <PostingCard reduced={reduced} paused={!visible} />
            </div>
          )}
        </>
      )}
      {/* Sign-in panel: page colour behind the heading at the top and the footer at the bottom */}
      {panel && <div className="absolute inset-0 bg-[linear-gradient(to_bottom,hsl(var(--background)/0.92)_0%,hsl(var(--background)/0.55)_45%,hsl(var(--background)/0.35)_70%,hsl(var(--background)/0.9)_100%)]" />}
      {/* Sign-in backdrop: the wall softened behind a centred card */}
      {variant === 'backdrop' && <div className="absolute inset-0 bg-background/70 backdrop-blur-[6px] dark:bg-background/55" />}
      {/* Page band: text sits on the left, clips show through on the right */}
      {variant === 'band' && <div className="absolute inset-0 bg-[linear-gradient(to_right,hsl(var(--background))_0%,hsl(var(--background)/0.92)_40%,hsl(var(--background)/0.4)_100%),linear-gradient(to_bottom,transparent_70%,hsl(var(--background))_100%)]" />}
    </div>
  );
}
