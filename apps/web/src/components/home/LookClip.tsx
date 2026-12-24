'use client';

import React, { useEffect, useRef, useState } from 'react';
import { usePrefersReducedMotion } from './HeroClip';

/** The example video of a look, playing silently while most of it is on screen; its still for less motion. */
export function LookClip({ id, paused = false }: { id: string; paused?: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const still = usePrefersReducedMotion();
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
    if (onScreen && !still && !paused) void element.play().catch(() => undefined);
    else element.pause();
  }, [onScreen, still, paused]);

  return (
    <video ref={video} src={`/media/looks/${id}.mp4`} poster={`/media/looks/${id}.jpg`} muted loop playsInline preload="none"
      tabIndex={-1} aria-hidden className="absolute inset-0 h-full w-full object-cover" />
  );
}
