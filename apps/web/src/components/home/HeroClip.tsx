'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play, Volume2, VolumeX } from 'lucide-react';

const MOTION_KEY = 'clipnetwork.motion';
const MOTION_EVENT = 'clipnetwork:motion';

function motionPausedByVisitor() {
  try { return window.localStorage.getItem(MOTION_KEY) === 'paused'; } catch { return false; }
}

/**
 * Pause or resume everything that moves by itself on the public pages (autoplay videos, the
 * signal path). Remembered in this browser and marked on <html> so CSS animations stop too.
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
