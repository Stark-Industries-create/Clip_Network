'use client';

import React, { useEffect, useRef } from 'react';
import Link from 'next/link';
import { Check, Clapperboard } from 'lucide-react';
import { cn } from '@/lib/utils';
import { grade, scoreTone } from '@/lib/clip-scores';
import { HeroClipWall, usePrefersReducedMotion } from '@/components/home/HeroClip';
import { PosterTitle, Timecode } from '@/components/brand/Poster';

/** Grades for the sample moment from the space station interview, as the review card shows them. */
const GRADES = [
  { label: 'Hook', score: 96 },
  { label: 'Flow', score: 90 },
  { label: 'Value', score: 85 },
];

const SCORE = 94;

/**
 * The left panel of the log-in and sign-up pages: the logo, a heading, and a real clip made by Clip Network
 * playing muted in a phone-shaped card with its score and grades on top. With reduced motion it shows the
 * still frame. The clip and badges are decoration; the caption under them says what they show.
 */
export function AuthShowcase({ eyebrow, title, children }: { eyebrow: string; title: string; children?: React.ReactNode }) {
  const video = useRef<HTMLVideoElement>(null);
  const reduced = usePrefersReducedMotion();

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (reduced) element.pause();
    // Browsers allow muted autoplay; if one refuses, the still frame stays.
    else void element.play().catch(() => undefined);
  }, [reduced]);

  return (
    <div className="relative hidden overflow-hidden border-r border-border bg-background lg:col-span-5 lg:flex">
      <HeroClipWall variant="panel" />
      <div className="relative flex w-full flex-col justify-between gap-8 p-10">
      <Link href="/" className="flex items-center gap-2.5">
        <div className="flex h-8 w-8 items-center justify-center rounded-md bg-primary text-primary-foreground">
          <Clapperboard className="h-4 w-4" />
        </div>
        <span className="font-display text-base font-semibold">Clip Network</span>
      </Link>

      <div className="space-y-8">
        <div className="max-w-sm space-y-4">
          <Timecode code="REC" label={eyebrow} />
          <PosterTitle as="h2" text={title} className="text-[44px] xl:text-[52px]" />
          {children}
        </div>

        <figure className="w-44 xl:w-52">
          <div aria-hidden="true" className="relative aspect-[9/16] overflow-hidden rounded-2xl border border-border bg-black shadow-2xl ring-1 ring-primary/40 shadow-black/40">
            <video
              ref={video}
              className="h-full w-full object-cover"
              src="/media/styles/high-energy.mp4"
              poster="/media/styles/high-energy.jpg"
              muted
              loop
              playsInline
              preload={reduced ? 'none' : 'metadata'}
            />
            <span className="absolute left-2 top-2 rounded-lg bg-background/85 px-2 py-1 text-center backdrop-blur">
              <span className={cn('block font-display text-xl font-bold leading-none tabular-nums', scoreTone(SCORE))}>{SCORE}</span>
              <span className="block text-[9px] font-mono text-muted-foreground">score</span>
            </span>
            <div className="absolute inset-x-0 bottom-0 space-y-1.5 bg-gradient-to-t from-background/90 to-transparent p-2 pt-8">
              <div className="flex flex-wrap gap-1">
                {GRADES.map((g) => (
                  <span key={g.label} className="inline-flex items-center gap-1 rounded-md bg-background/85 px-1.5 py-0.5 text-[10px] font-medium backdrop-blur">
                    <span className="text-muted-foreground">{g.label}</span>
                    <span className={cn('font-mono font-semibold', scoreTone(g.score))}>{grade(g.score)}</span>
                  </span>
                ))}
              </div>
              <span className="inline-flex w-full items-center justify-center gap-1 rounded-md bg-primary py-1 text-[10px] font-semibold text-primary-foreground">
                <Check className="h-3 w-3" /> Approve
              </span>
            </div>
          </div>
          <figcaption className="mt-2.5 text-[11px] leading-snug text-muted-foreground">
            A clip from a NASA space station interview, scored {SCORE} out of 100 with its grades. NASA does not endorse Clip Network.
          </figcaption>
        </figure>
      </div>

      <div className="text-[11px] text-muted-foreground">© {new Date().getFullYear()} Clip Network</div>
      </div>
    </div>
  );
}
