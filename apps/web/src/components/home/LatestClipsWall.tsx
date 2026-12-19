'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Thumbnail } from '@/components/ui/profile-photo';
import { useAuth } from '@/components/providers/AuthProvider';
import { type ClipListItem } from '@/lib/saas-types';
import { clock } from '@/lib/clip-scores';
import { getMediaUrl } from '@/lib/media-url-cache';
import { cn } from '@/lib/utils';

const AWAITING_REVIEW = ['AWAITING_APPROVAL', 'NEEDS_REVIEW'];

/** One word and a small square of colour for where the clip stands, the way a list says it at a glance. */
function standing(clip: ClipListItem): { label: string; tone: string } | null {
  if (AWAITING_REVIEW.includes(clip.approvalStatus)) return { label: 'Waiting', tone: 'bg-warning' };
  if (clip.approvalStatus === 'REJECTED') return { label: 'Rejected', tone: 'bg-muted-foreground' };
  if (clip.approvalStatus === 'APPROVED') return { label: 'Approved', tone: 'bg-success' };
  return null;
}

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A clip frame that plays silently after the pointer or focus rests on it for a moment (never with reduced motion). */
function ClipFrame({ clip }: { clip: ClipListItem }) {
  const { token } = useAuth();
  const [active, setActive] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!active || reducedMotion()) { setPreview(null); return; }
    let live = true;
    const timer = window.setTimeout(() => {
      void getMediaUrl(token, clip.id).then((url) => { if (live) setPreview(url); });
    }, 300);
    return () => { live = false; window.clearTimeout(timer); };
  }, [active, token, clip.id]);

  const state = standing(clip);
  const score = clip.highlight?.totalScore;
  return (
    <Link href={`/clips/${clip.id}`}
      onPointerEnter={() => setActive(true)} onPointerLeave={() => setActive(false)}
      onFocus={() => setActive(true)} onBlur={() => setActive(false)}
      className="group block rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
      <span className="relative block aspect-[9/16] overflow-hidden rounded-xl bg-muted ring-primary transition-shadow duration-150 group-hover:ring-2 motion-reduce:transition-none">
        <Thumbnail src={clip.thumbnailUrl ?? clip.sourceVideo?.thumbnailUrl}
          className="h-full w-full rounded-none object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover:scale-100" />
        {preview && <video src={preview} muted autoPlay loop playsInline aria-hidden className="absolute inset-0 h-full w-full object-cover" />}
        {/* A shade at the foot keeps the length readable on bright frames. */}
        <span aria-hidden className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/60 to-transparent" />
        {typeof score === 'number' && (
          <span className="absolute left-2 top-2 rounded-md bg-black/70 px-1.5 py-0.5 font-mono text-xs font-medium tabular-nums text-white">
            {Math.round(score)}<span className="sr-only"> out of 100</span>
          </span>
        )}
        <span className="absolute bottom-2 right-2 font-mono text-xs tabular-nums text-white">{clock(clip.durationSec)}</span>
      </span>
      <span className="mt-2 line-clamp-2 min-h-10 text-sm font-medium leading-5" title={clip.title}>{clip.title}</span>
      {state && (
        <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <span aria-hidden className={cn('h-1.5 w-1.5 rounded-[2px]', state.tone)} />{state.label}
        </span>
      )}
    </Link>
  );
}

/**
 * Home's row of the newest finished clips: the footage itself, large, with its score and length on the frame and
 * where it stands underneath. Hovering a frame plays it. Renders nothing until there is a finished clip.
 */
export function LatestClipsWall({ clips, className }: { clips: ClipListItem[]; className?: string }) {
  const latest = clips.filter((c) => c.executionStatus === 'COMPLETED' && !c.archivedAt).slice(0, 6);
  if (!latest.length) return null;
  return (
    <section aria-labelledby="latest-clips-title" className={cn('min-w-0', className)}>
      <div className="mb-4 flex items-baseline justify-between gap-3">
        <h2 id="latest-clips-title" className="font-display text-lg font-semibold">Latest clips</h2>
        <Link href="/clips" className="inline-flex min-h-6 items-center text-sm text-muted-foreground hover:text-foreground hover:underline">All clips</Link>
      </div>
      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
        {latest.map((clip) => <li key={clip.id} className="min-w-0"><ClipFrame clip={clip} /></li>)}
      </ul>
    </section>
  );
}
