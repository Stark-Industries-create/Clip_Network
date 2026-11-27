'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Play, Volume2, VolumeX } from 'lucide-react';

/** True when the visitor asked their system for less motion; then nothing plays by itself. */
export function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(query.matches);
    const change = () => setReduced(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return reduced;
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
      <div className="relative aspect-[9/16] overflow-hidden rounded-[2rem] border-[6px] border-zinc-900 bg-black shadow-2xl shadow-primary/10 ring-1 ring-border">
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
          className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur transition-colors hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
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
