'use client';

import Link from 'next/link';
import { Thumbnail } from '@/components/ui/profile-photo';
import { type ClipListItem } from '@/lib/saas-types';
import { clock } from '@/lib/clip-scores';
import { cn } from '@/lib/utils';

const AWAITING_REVIEW = ['AWAITING_APPROVAL', 'NEEDS_REVIEW'];

/**
 * Home's monitor wall: the four newest finished clips as frames, under the work in progress. It puts the person's own
 * footage on the page (the landing is full of pictures; the app was all boxes and text) and shows at a glance
 * what the last paste turned into. Clips waiting for a decision carry a small amber "Review" tag.
 * Renders nothing until there is a finished clip.
 */
export function LatestClipsWall({ clips, className }: { clips: ClipListItem[]; className?: string }) {
  const latest = clips.filter((c) => c.executionStatus === 'COMPLETED' && !c.archivedAt).slice(0, 4);
  if (!latest.length) return null;
  return (
    <section aria-labelledby="latest-clips-title" className={cn('min-w-0', className)}>
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h3 id="latest-clips-title" className="font-display text-sm font-semibold">Latest clips</h3>
        <Link href="/clips" className="text-xs text-muted-foreground hover:text-foreground hover:underline">All clips</Link>
      </div>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:max-w-2xl">
        {latest.map((clip) => {
          const waiting = AWAITING_REVIEW.includes(clip.approvalStatus);
          return (
            <li key={clip.id} className="min-w-0">
              <Link href={`/clips/${clip.id}`} className="group block rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className="relative block aspect-[9/16] overflow-hidden rounded-md border border-border bg-muted">
                  <Thumbnail src={clip.thumbnailUrl ?? clip.sourceVideo?.thumbnailUrl}
                    className="h-full w-full rounded-none object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover:scale-100" />
                  {waiting && (
                    <span className="absolute left-1.5 top-1.5 rounded-[4px] bg-black/80 px-1.5 py-0.5 text-xs font-medium text-amber-300">Review</span>
                  )}
                  <span className="absolute bottom-1.5 right-1.5 rounded-[4px] bg-black/75 px-1.5 py-0.5 font-mono text-xs tabular-nums text-white">
                    {clock(clip.durationSec)}
                  </span>
                </span>
                <span className="mt-1.5 line-clamp-2 text-xs leading-4 text-muted-foreground group-hover:text-foreground" title={clip.title}>
                  {clip.title}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
