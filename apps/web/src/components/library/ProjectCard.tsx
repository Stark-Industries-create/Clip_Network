'use client';

import { recordingProgress } from '@/lib/recording-progress';
import React from 'react';
import Link from 'next/link';
import { Clapperboard, Clock, Scissors } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusBadge } from '@/components/ui/status-badge';
import { clock } from '@/components/ReplayStart';
import { cn } from '@/lib/utils';
import { useSharpImage } from '@/lib/thumbnails';

/** One recording as `GET /api/v1/monitor/videos` returns it; only the fields the library shows. */
export interface LibraryRecording {
  id: string;
  title: string;
  detectionStatus: string;
  analysisStartedAt?: string | null;
  clipJobId?: string;
  videoUrl?: string;
  thumbnailUrl?: string | null;
  durationSec?: number;
  clips?: { id: string; executionStatus?: string }[];
  creator?: { displayName: string; avatarUrl?: string | null };
}

/**
 * Shared shell for every library tile (dropzone, project, skeleton): the same rounded frame, border and
 * hover lift, so the grid lines up whatever is loading. The lift is switched off for reduced motion.
 */
export const TILE_CLASSES = cn(
  'group relative flex h-full min-w-0 flex-col overflow-hidden rounded-xl border bg-card',
  'transition-all duration-150 ease-out hover:-translate-y-0.5 hover:shadow-lg hover:shadow-black/20',
  'motion-reduce:transition-none motion-reduce:hover:translate-y-0',
);

/** The text under the picture: a fixed height, so cards and skeletons are exactly the same size. */
const BODY_CLASSES = 'flex h-[4.75rem] flex-col justify-between gap-1.5 p-3';

/** A recording's picture, or our own placeholder: a clapperboard on a faint lime grid. */
function Cover({ src: original, title }: { src?: string | null; title: string }) {
  const { src, failed, onError, onLoad } = useSharpImage(original);
  if (src && !failed) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={onError} onLoad={onLoad}
      className="h-full w-full object-cover" />;
  }
  return (
    <div aria-hidden="true" className="relative flex h-full w-full items-center justify-center bg-secondary">
      <div className="absolute inset-0 bg-[linear-gradient(hsl(var(--primary)/0.08)_1px,transparent_1px),linear-gradient(90deg,hsl(var(--primary)/0.08)_1px,transparent_1px)] bg-[size:24px_24px]" />
      <div className="relative flex flex-col items-center gap-1.5 text-muted-foreground">
        <Clapperboard className="h-7 w-7 text-primary/70" />
        <span className="max-w-[12rem] truncate px-2 font-display text-xs font-mono">{title.slice(0, 24)}</span>
      </div>
    </div>
  );
}

/** A 16:9 project card: picture, title, status, clip count and length. Opens the recording's page. */
export function ProjectCard({ recording }: { recording: LibraryRecording }) {
  const progress = recordingProgress(recording);
  const clipCount = recording.clips?.length;
  // A length of 0 means the platform has not told us yet, so nothing is shown rather than "0:00".
  const duration = recording.durationSec && recording.durationSec > 0 ? clock(recording.durationSec) : null;
  return (
    <li className="min-w-0">
      <Link
        href={`/replays/${recording.id}`}
        aria-label={`Open ${recording.title}`}
        className={cn(TILE_CLASSES, 'border-border hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background')}
      >
        <div className="relative aspect-video w-full overflow-hidden bg-muted">
          <Cover src={recording.thumbnailUrl} title={recording.title} />
          {duration && (
            <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-md bg-background/85 px-1.5 py-0.5 text-xs font-medium tabular-nums text-foreground backdrop-blur-sm">
              <Clock className="h-3 w-3" aria-hidden />
              <span className="sr-only">Length </span>{duration}
            </span>
          )}
          <span className="absolute left-2 top-2">
            <StatusBadge status={recording.detectionStatus} size="sm" dot className="bg-background/85 backdrop-blur-sm" />
          </span>
        </div>
        <div className={BODY_CLASSES}>
          <p className="line-clamp-1 text-sm font-medium group-hover:text-primary">{recording.title}</p>
          {/* While work is under way the progress takes this line's place, so every card keeps the same height. */}
          {!progress && <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            {clipCount !== undefined && (
              <span className="inline-flex shrink-0 items-center gap-1 tabular-nums">
                <Scissors className="h-3.5 w-3.5" aria-hidden />
                {clipCount} {clipCount === 1 ? 'clip' : 'clips'}
              </span>
            )}
            {recording.creator && <span className="min-w-0 truncate">{clipCount !== undefined && '· '}{recording.creator.displayName}</span>}
          </div>}
          {progress && (
            <div className="min-w-0 space-y-1">
              <p role="status" className="min-w-0 truncate text-xs text-foreground/80">{progress.text}</p>
              {progress.share !== null && (
                <div aria-hidden className="h-1 overflow-hidden rounded-[2px] bg-secondary">
                  <span className="block h-full bg-foreground/70 transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${Math.round(progress.share * 100)}%` }} />
                </div>
              )}
            </div>
          )}
        </div>
      </Link>
    </li>
  );
}

/** A loading placeholder with exactly the card's size: a 16:9 picture and the fixed-height text block. */
export function ProjectCardSkeleton() {
  return (
    <li className="min-w-0">
      <div className={cn(TILE_CLASSES, 'border-border hover:translate-y-0 hover:shadow-none')}>
        <Skeleton className="aspect-video w-full rounded-none" />
        <div className={BODY_CLASSES}>
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-1/3" />
        </div>
      </div>
    </li>
  );
}
