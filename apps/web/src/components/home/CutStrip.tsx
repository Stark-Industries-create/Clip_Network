'use client';

import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { MotionToggle } from './HeroClip';
import { LookClip } from './LookClip';
import { HERO_LOOKS } from './looks';

/**
 * The logo's movement told with real footage: one strip of unedited video, a blade passes, and the pieces part into
 * finished clips (`.cn-strip` in globals.css). "Show the originals" closes them back into the strip. The finished clips
 * are the resting state, so the page reads the same without scripts and for people who asked for less motion.
 */
export function CutStrip() {
  const [raw, setRaw] = useState(false);
  return (
    <figure>
      <ul className="cn-strip" data-raw={raw || undefined}>
        {HERO_LOOKS.map((look, i) => (
          <li key={look.id} style={{ '--i': i } as React.CSSProperties}>
            <div className="cn-strip-clip">
              <LookClip id={look.id} paused={raw} />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/media/raw/${look.id}.jpg`} alt="" className="cn-strip-raw" />
            </div>
            <span className="cn-strip-name">{look.name}</span>
          </li>
        ))}
      </ul>
      <figcaption className="mx-auto mt-2 flex max-w-[1520px] flex-wrap items-center justify-between gap-3 px-4 text-left text-sm text-muted-foreground sm:px-6">
        <span>Stock footage from Pexels, edited by Clip Network.</span>
        <span className="flex gap-2">
          <Button variant="outline" size="sm" className="pointer-coarse:min-h-11" onClick={() => setRaw((now) => !now)}>
            {raw ? 'Show the clips' : 'Show the originals'}
          </Button>
          <MotionToggle />
        </span>
      </figcaption>
    </figure>
  );
}
