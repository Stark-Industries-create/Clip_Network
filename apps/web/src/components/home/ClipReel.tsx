'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { MotionToggle, usePrefersReducedMotion } from './HeroClip';

/** Moments from a clip posted on the Double Coverage Podcast Instagram (@doublecoveragedaily5). */
const POSTED = [
  { id: 'double-coverage-1', label: 'The host opens, with a title card and captions' },
  { id: 'double-coverage-2', label: 'The guest tells a story, captioned word by word' },
  { id: 'double-coverage-3', label: 'The host laughs' },
  { id: 'double-coverage-4', label: 'Host and guest go back and forth' },
] as const;

/** Plays muted while at least half of it is on screen; a click turns its sound on or off. */
function ReelClip({ id, label, still, loud, onSound }: { id: string; label: string; still: boolean; loud: boolean; onSound: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [onScreen, setOnScreen] = useState(false);

  useEffect(() => {
    const element = video.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting), { threshold: 0.5 });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    element.muted = !loud;
    if (onScreen && (!still || loud)) void element.play().catch(() => undefined);
    else element.pause();
  }, [onScreen, still, loud]);

  return (
    <li className="w-[44vw] max-w-[240px] shrink-0 snap-start sm:w-auto sm:max-w-none sm:shrink">
      <button type="button" onClick={onSound} aria-pressed={loud} aria-label={`${label}. Sound`}
        className="relative block w-full overflow-hidden rounded-lg border border-border bg-black outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
        <video ref={video} className="aspect-[9/16] w-full object-cover" src={`/media/posted/${id}.mp4`} poster={`/media/posted/${id}.jpg`}
          muted loop playsInline preload="none" tabIndex={-1} aria-hidden />
        <span aria-hidden className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-md bg-black/60 text-white">
          {loud ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
        </span>
      </button>
    </li>
  );
}

/** Finished clips under the home page's paste box: the result, shown before anything is asked of the visitor. */
export function ClipReel() {
  const still = usePrefersReducedMotion();
  const [loud, setLoud] = useState<string | null>(null);
  return (
    <figure>
      <ul className="-mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:grid sm:grid-cols-4 sm:gap-4 sm:overflow-visible sm:px-0">
        {POSTED.map((clip) => (
          <ReelClip key={clip.id} {...clip} still={still} loud={loud === clip.id} onSound={() => setLoud((now) => (now === clip.id ? null : clip.id))} />
        ))}
      </ul>
      <figcaption className="mt-4 flex flex-wrap items-center justify-between gap-3 text-left text-sm text-muted-foreground">
        <span>
          Moments from a Double Coverage Podcast clip,{' '}
          <a href="https://www.instagram.com/doublecoveragedaily5/" target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-foreground">as posted on Instagram</a>.
        </span>
        <MotionToggle />
      </figcaption>
    </figure>
  );
}
