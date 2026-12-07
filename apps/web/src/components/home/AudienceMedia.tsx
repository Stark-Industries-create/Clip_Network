'use client';

import React, { useEffect, useRef } from 'react';

/**
 * A still that comes alive: the poster shows by default, and the clip plays only while its card is hovered
 * or focused, so three cards never decode video at once and touch screens keep the light still.
 * Stays still with reduced motion. Media from Pexels (free licence).
 */
export function AudienceMedia({ src, poster, label, position = 'center' }: { src: string; poster: string; label: string; position?: string }) {
  const frame = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const card = frame.current?.closest('article');
    const clip = video.current;
    if (!card || !clip) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const play = () => {
      if (reduced.matches) return;
      if (clip.preload !== 'auto') clip.preload = 'auto';
      void clip.play().catch(() => undefined);
    };
    const stop = () => clip.pause();
    card.addEventListener('pointerenter', play);
    card.addEventListener('pointerleave', stop);
    card.addEventListener('focusin', play);
    card.addEventListener('focusout', stop);
    return () => {
      card.removeEventListener('pointerenter', play);
      card.removeEventListener('pointerleave', stop);
      card.removeEventListener('focusin', play);
      card.removeEventListener('focusout', stop);
    };
  }, []);

  return (
    <div ref={frame} className="relative -mx-5 -mt-5 aspect-[16/9] overflow-hidden rounded-t-lg bg-black sm:-mx-6 sm:-mt-6">
      <video
        ref={video}
        src={src}
        poster={poster}
        muted
        loop
        playsInline
        preload="none"
        aria-hidden
        className="h-full w-full object-cover opacity-80 transition-[transform,opacity] duration-500 ease-out group-hover:scale-[1.04] group-hover:opacity-100 motion-reduce:transition-none motion-reduce:group-hover:scale-100"
        style={{ objectPosition: position }}
      />
      {/* Fade into the card, so the text below reads as part of the same piece. */}
      <div aria-hidden className="absolute inset-0 bg-gradient-to-t from-card via-card/10 to-transparent" />
      <span className="absolute left-3 top-3 flex items-center gap-1.5 rounded-sm bg-black/70 px-2 py-1 font-mono text-[11px] text-white/80">
        <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-white/50 transition-colors group-hover:bg-[hsl(75_95%_52%)]" />
        {label}
      </span>
    </div>
  );
}
