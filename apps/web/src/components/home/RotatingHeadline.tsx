'use client';

import React, { useEffect, useState } from 'react';
import { BrandLogo, type Brand } from './BrandLogo';
import { usePrefersReducedMotion } from './HeroClip';

/** What goes in: any long video, not only streams. */
const CONTENT = ['Streams', 'Podcasts', 'Movies', 'Music videos', 'Interviews', 'Vlogs'];

/** Where it comes out, each in its own mark and brand colour (black ones turn white on the dark theme). */
const PLATFORMS: { brand: Brand; name: string; color: string }[] = [
  { brand: 'tiktok', name: 'TikTok', color: 'text-black dark:text-white [text-shadow:-0.035em_0_#25F4EE,0.035em_0_#FE2C55]' },
  { brand: 'youtube', name: 'YouTube', color: 'text-[#FF0000]' },
  { brand: 'instagram', name: 'Instagram', color: 'bg-[linear-gradient(90deg,#FA7E1E,#D62976_45%,#962FBF_75%,#4F5BD5)] bg-clip-text text-transparent' },
  { brand: 'facebook', name: 'Facebook', color: 'text-[#0866FF]' },
  { brand: 'x', name: 'X', color: 'text-black dark:text-white' },
];

/**
 * The hero headline. The first line cycles through kinds of video and the last through the platforms we
 * post to, each with its logo. Screen readers get one stable sentence; with reduced motion the words stay
 * on "Streams in. Clips out. Posted everywhere."
 */
export function RotatingHeadline() {
  const reduced = usePrefersReducedMotion();
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (reduced) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 2200);
    return () => window.clearInterval(id);
  }, [reduced]);

  const content = reduced ? 'Streams' : CONTENT[tick % CONTENT.length];
  const platform = reduced ? null : PLATFORMS[tick % PLATFORMS.length];

  return (
    <h1 className="font-poster text-[54px] sm:text-[80px] lg:text-[96px]">
      <span className="sr-only">
        Streams, podcasts, movies and music videos in. Clips out. Posted to TikTok, YouTube, Instagram, Facebook and X.
      </span>
      <span aria-hidden="true">
        <span className="inline-block whitespace-nowrap text-[min(1em,calc((100vw-40px)/9))]">
          <span key={content} className="inline-block motion-safe:animate-[fade-up_350ms_ease-out]">{content}</span> in.
        </span>
        <br />
        Clips out.
        <br />
        <span className="inline-flex items-center whitespace-nowrap text-[min(1em,calc((100vw-40px)/12.4))] italic">
          <span className="bg-primary px-2 text-primary-foreground dark:bg-transparent dark:px-0 dark:text-[hsl(var(--primary))]">
            {platform ? 'Posted to' : 'Posted everywhere.'}
          </span>
          {platform && (
            <span key={platform.brand} className="ml-[0.28em] inline-flex items-center gap-[0.18em] motion-safe:animate-[fade-up_350ms_ease-out]">
              <BrandLogo brand={platform.brand} className={`h-[0.72em] w-[0.72em] shrink-0 ${platform.brand === 'instagram' ? '' : platform.color.replace(/\[text-shadow[^\]]*\]/, '')}`} />
              <span className={`pr-[0.08em] ${platform.color}`}>{platform.name}.</span>
            </span>
          )}
        </span>
      </span>
    </h1>
  );
}
