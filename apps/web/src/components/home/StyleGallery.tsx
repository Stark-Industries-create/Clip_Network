'use client';

import React, { useRef, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { usePrefersReducedMotion } from './HeroClip';

/** Moments from a clip posted on the Double Coverage Podcast Instagram (@doublecoveragedaily5). */
const POSTED = [
  { id: 'double-coverage-1', label: 'Cold open', detail: 'Title card and host intro in the first second.' },
  { id: 'double-coverage-2', label: 'Guest story', detail: 'Word-by-word captions that follow every line.' },
  { id: 'double-coverage-3', label: 'The laugh', detail: 'Cut on the reaction, not a beat late.' },
  { id: 'double-coverage-4', label: 'The back-and-forth', detail: 'Host and guest, reframed to vertical.' },
] as const;

/** One posted clip: plays muted while pointed at; a click plays it with sound. */
function PostedCard({ id, label, detail, reduced }: { id: string; label: string; detail: string; reduced: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [sound, setSound] = useState(false);
  const play = () => { if (!reduced) void video.current?.play().catch(() => undefined); };
  const stop = () => {
    const element = video.current;
    if (!element) return;
    element.pause();
    element.currentTime = 0;
    element.muted = true;
    setSound(false);
  };
  const toggleSound = () => {
    const element = video.current;
    if (!element) return;
    element.muted = !element.muted;
    setSound(!element.muted);
    if (element.paused) void element.play().catch(() => undefined);
  };
  return (
    <li className="group">
      <button
        type="button"
        onMouseEnter={play}
        onMouseLeave={stop}
        onFocus={play}
        onBlur={stop}
        onClick={toggleSound}
        className="relative block w-full overflow-hidden rounded-lg border border-border bg-black text-left transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary group-hover:border-foreground/30"
        aria-label={`${label}: ${detail} ${sound ? 'Turn the sound off' : 'Play with sound'}.`}
      >
        <video
          ref={video}
          className="aspect-[9/16] w-full object-cover"
          src={`/media/posted/${id}.mp4`}
          poster={`/media/posted/${id}.jpg`}
          muted
          loop
          playsInline
          preload="none"
        />
        <span aria-hidden className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white">
          {sound ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
        </span>
      </button>
      <p className="mt-2 text-sm font-medium">{label}</p>
      <p className="text-xs leading-relaxed text-muted-foreground">{detail}</p>
    </li>
  );
}

/** Real clips we posted, so visitors see finished work before signing up. */
export function StyleGallery() {
  const reduced = usePrefersReducedMotion();
  return (
    <ul className="grid grid-cols-2 gap-x-4 gap-y-6 lg:grid-cols-4">
      {POSTED.map((clip) => <PostedCard key={clip.id} {...clip} reduced={reduced} />)}
    </ul>
  );
}
