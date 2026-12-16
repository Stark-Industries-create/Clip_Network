'use client';

import React from 'react';
import Link from 'next/link';
import { Thumbnail } from '@/components/ui/profile-photo';
import type { StageCounts, StatusParam } from '@/lib/clip-stages';
import { StatusList, railLabel } from './FilterRail';

/**
 * The rail in recording mode (?recording=<id>): the recording itself, a way back to every clip, and Status with the
 * counts for this recording. There is no page search, Group by or Order here: the recording's clip grid keeps its
 * own search, Show and Sort, and the Status chosen here narrows what it is given.
 */
export function RecordingRailCard({ title, thumbnailUrl, creator, status, setStatus, counts }: {
  title: string | null;
  thumbnailUrl: string | null;
  creator: string | null;
  status: StatusParam;
  setStatus: (value: StatusParam) => void;
  counts: StageCounts | null;
}) {
  return (
    <aside aria-label="Recording"
      className="sticky top-[72px] hidden max-h-[calc(100vh-88px)] space-y-5 self-start overflow-y-auto border-r border-border pr-4 md:block">
      <div className="space-y-2">
        <Thumbnail src={thumbnailUrl} className="aspect-video h-16 w-auto rounded-md border border-border" />
        {title && <p className="line-clamp-2 font-display text-[15px] font-semibold leading-snug">{title}</p>}
        {creator && <p className="text-sm text-muted-foreground">{creator}</p>}
        <Link href="/clips" className="inline-block text-sm underline underline-offset-2 hover:no-underline">Show all clips</Link>
      </div>
      <div className="space-y-2">
        <p className={railLabel}>Status</p>
        <StatusList value={status} onChange={setStatus} counts={counts} />
      </div>
    </aside>
  );
}
