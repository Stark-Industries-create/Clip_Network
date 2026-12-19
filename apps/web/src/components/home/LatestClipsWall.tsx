'use client';

import Link from 'next/link';
import { Thumbnail } from '@/components/ui/profile-photo';
import { type ClipListItem } from '@/lib/saas-types';
import { clock } from '@/lib/clip-scores';
import { cn } from '@/lib/utils';

const AWAITING_REVIEW = ['AWAITING_APPROVAL', 'NEEDS_REVIEW'];

/** One word and a small square of colour for where the clip stands, the way a list says it at a glance. */
function standing(clip: ClipListItem): { label: string; tone: string } | null {
  if (AWAITING_REVIEW.includes(clip.approvalStatus)) return { label: 'Waiting', tone: 'bg-warning' };
  if (clip.approvalStatus === 'REJECTED') return { label: 'Rejected', tone: 'bg-muted-foreground' };
  if (clip.approvalStatus === 'APPROVED') return { label: 'Approved', tone: 'bg-success' };
  return null;
}

/**
 * Home's row of the newest finished clips: the footage itself, with its score and length on the frame and where it
 * stands underneath. Video carries the page's colour; the text around it stays quiet. Renders nothing until there
 * is a finished clip.
 */
export function LatestClipsWall({ clips, className }: { clips: ClipListItem[]; className?: string }) {
  const latest = clips.filter((c) => c.executionStatus === 'COMPLETED' && !c.archivedAt).slice(0, 8);
  if (!latest.length) return null;
  return (
    <section aria-labelledby="latest-clips-title" className={cn('min-w-0', className)}>
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 id="latest-clips-title" className="font-display text-base font-semibold">Latest clips</h2>
        <Link href="/clips" className="inline-flex min-h-6 items-center text-sm text-muted-foreground hover:text-foreground hover:underline">All clips</Link>
      </div>
      <ul className="grid grid-cols-2 gap-3.5 sm:grid-cols-4 lg:grid-cols-6 2xl:grid-cols-8">
        {latest.map((clip) => {
          const state = standing(clip);
          const score = clip.highlight?.totalScore;
          return (
            <li key={clip.id} className="min-w-0">
              <Link href={`/clips/${clip.id}`} className="group block rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className="relative block aspect-[9/16] overflow-hidden rounded-lg bg-muted">
                  <Thumbnail src={clip.thumbnailUrl ?? clip.sourceVideo?.thumbnailUrl}
                    className="h-full w-full rounded-none object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover:scale-100" />
                  {typeof score === 'number' && (
                    <span className="absolute left-1.5 top-1.5 rounded bg-black/70 px-1.5 py-0.5 font-mono text-xs font-medium tabular-nums text-white">
                      {Math.round(score)}<span className="sr-only"> out of 100</span>
                    </span>
                  )}
                  <span className="absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 font-mono text-xs tabular-nums text-white">
                    {clock(clip.durationSec)}
                  </span>
                </span>
                <span className="mt-2 line-clamp-2 text-sm font-medium leading-snug" title={clip.title}>{clip.title}</span>
                {state && (
                  <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span aria-hidden className={cn('h-1.5 w-1.5 rounded-[2px]', state.tone)} />{state.label}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
