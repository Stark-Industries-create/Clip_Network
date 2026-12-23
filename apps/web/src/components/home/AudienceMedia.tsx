'use client';

import React, { useEffect, useRef } from 'react';

/**
 * A still that comes alive: the poster shows by default, and the clip plays only while its card is hovered
 * or focused, so three cards never decode video at once and touch screens keep the light still.
 * Stays still with reduced motion. Media from Pexels (free licence).
 */
export function AudienceMedia({ src, poster, position = 'center' }: { src: string; poster: string; position?: string }) {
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
    <div ref={frame} className="aspect-[16/10] overflow-hidden rounded-lg bg-black">
      <video
        ref={video}
        src={src}
        poster={poster}
        muted
        loop
        playsInline
        preload="none"
        aria-hidden
        className="h-full w-full object-cover "
        style={{ objectPosition: position }}
      />
    </div>
  );
}
