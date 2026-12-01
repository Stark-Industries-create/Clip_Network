'use client';

import React, { useRef } from 'react';
import { usePrefersReducedMotion } from './HeroClip';

const STYLES = [
  { id: 'high-energy', name: 'High energy', description: 'Big word-fill captions, emoji, sound effects and zooms.' },
  { id: 'bold-creator', name: 'Bold creator', description: 'Popping words, key words highlighted, a vivid picture.' },
  { id: 'clean-minimal', name: 'Clean minimal', description: 'Small white lower-case captions, no effects.' },
  { id: 'podcast-premium', name: 'Podcast premium', description: 'Warm picture, clear voice, calm captions on a soft box.' },
  { id: 'cinematic', name: 'Cinematic', description: 'Small centred captions, film colour, slow and quiet.' },
  { id: 'comedy', name: 'Comedy', description: 'Bouncy captions with symbols, punchy sound and zooms.' },
] as const;

/** One style: its still frame, playing the same moment in that style while pointed at or focused. */
function StyleCard({ id, name, description, reduced }: { id: string; name: string; description: string; reduced: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const play = () => { if (!reduced) void video.current?.play().catch(() => undefined); };
  const stop = () => {
    const element = video.current;
    if (!element) return;
    element.pause();
    element.currentTime = 0;
  };
  return (
    <li className="group">
      <button
        type="button"
        onMouseEnter={play}
        onMouseLeave={stop}
        onFocus={play}
        onBlur={stop}
        onClick={() => (video.current?.paused ? play() : stop())}
        className="block w-full overflow-hidden rounded-2xl border border-border bg-black text-left transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary group-hover:border-foreground/30"
        aria-label={`${name}: ${description} Play the example.`}
      >
        <video
          ref={video}
          className="aspect-[9/16] w-full object-cover"
          src={`/media/styles/${id}.mp4`}
          poster={`/media/styles/${id}.jpg`}
          muted
          loop
          playsInline
          preload="none"
        />
      </button>
      <p className="mt-2 text-sm font-medium">{name}</p>
      <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
    </li>
  );
}

/** The same NASA moment in six editing styles, so visitors can see the difference before signing up. */
export function StyleGallery() {
  const reduced = usePrefersReducedMotion();
  return (
    <ul className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-6">
      {STYLES.map((style) => <StyleCard key={style.id} {...style} reduced={reduced} />)}
    </ul>
  );
}
