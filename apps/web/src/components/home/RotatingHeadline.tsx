'use client';

import React, { useEffect, useState } from 'react';
import { BrandLogo, type Brand } from './BrandLogo';
import { usePrefersReducedMotion } from './HeroClip';

/** Where it comes out, each in its own mark and brand colour (black ones turn white on the dark theme). */
const PLATFORMS: { brand: Brand; name: string; color: string }[] = [
  { brand: 'tiktok', name: 'TikTok', color: 'text-black dark:text-white [text-shadow:-0.035em_0_#25F4EE,0.035em_0_#FE2C55]' },
  { brand: 'youtube', name: 'YouTube', color: 'text-[#FF0000]' },
  { brand: 'instagram', name: 'Instagram', color: 'bg-[linear-gradient(90deg,#FA7E1E,#D62976_45%,#962FBF_75%,#4F5BD5)] bg-clip-text text-transparent' },
  { brand: 'facebook', name: 'Facebook', color: 'text-[#0866FF]' },
  { brand: 'x', name: 'X', color: 'text-black dark:text-white' },
];

/**
 * The hero headline: a mono h1 naming the product ("AI clip maker for streams, podcasts and long videos", the
 * home page's search phrase), then "Streams in. Clips out. Posted everywhere." on two lines at desktop width. Streams lead
 * and never rotate away. The last line starts on "everywhere" and then steps through the platforms we post to,
 * each with its logo, before coming back. Screen readers get one stable sentence; with reduced motion the
 * line stays on "Posted everywhere."
 */
export function RotatingHeadline() {
  const reduced = usePrefersReducedMotion();
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (reduced) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 2200);
    return () => window.clearInterval(id);
  }, [reduced]);

  // Step 0 is "everywhere", then one step per platform.
  const step = tick % (PLATFORMS.length + 1);
  const platform = reduced || step === 0 ? null : PLATFORMS[step - 1];

  return (
    <div className="font-poster text-[44px] leading-[0.95] sm:text-[64px] lg:text-[80px]">
      {/* The heading is only what the product is, in the words people search for. The poster line below is
          display type, kept out of the heading so the h1 stays short and every word of it appears on the page. */}
      <h1 className="mb-5 block font-mono text-[13px] font-normal normal-case leading-snug tracking-normal text-foreground/80 [text-shadow:0_0_14px_hsl(var(--background)),0_0_4px_hsl(var(--background))] sm:text-sm">
        AI clip maker for streams, podcasts and long videos
      </h1>
      <p className="sr-only">Streams in. Clips out. Posted everywhere: TikTok, YouTube, Instagram, Facebook and X.</p>
      <p aria-hidden="true">
        {/* Each half stays whole; on narrow screens the second half drops to its own line. */}
        <span className="whitespace-nowrap">Streams in.</span>{' '}
        <span className="whitespace-nowrap">Clips out.</span>
        <br />
        <span className="inline-flex items-center whitespace-nowrap text-[min(1em,calc((100vw-40px)/11))] italic">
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
      </p>
    </div>
  );
}
