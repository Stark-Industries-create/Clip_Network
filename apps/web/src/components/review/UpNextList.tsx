'use client';

import * as React from 'react';
import { AlertTriangle } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { Thumbnail } from '@/components/ui/profile-photo';
import type { ClipListItem } from '@/lib/saas-types';
import { isLandscapeFormat } from '@/lib/formats';
import { cn } from '@/lib/utils';
import { hasProblem } from './review-ui';

export { hasProblem } from './review-ui';

export interface UpNextListProps {
  clips: ClipListItem[]; currentId: string | null; onPick(id: string): void;
  selectMode: boolean; selected: Set<string>; selectable: (c: ClipListItem) => boolean;
  saving: Set<string>; onToggle(id: string, shift: boolean): void;
  moreCount: number; onMore(): void; header: React.ReactNode; fixedHeight: boolean;
}

/** The default header contents: "Up next" and how many rows are shown. The page swaps in BulkBar in select mode. */
export function UpNextHeading({ count }: { count: number }) {
  return (
    <>
      <span className="text-sm font-medium">Up next</span>
      <span className="font-mono text-xs tabular-nums text-muted-foreground">{count}</span>
    </>
  );
}

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * The queue beside the stage: one short row per waiting clip, the current one marked with a foreground rule (not
 * lime, which belongs to the one main action). Arrow keys reach it through roving tabindex: only the current row is
 * in the tab order. "Show 20 more" at the end also loads more on its own as it scrolls near.
 */
export function UpNextList({
  clips, currentId, onPick, selectMode, selected, selectable, saving, onToggle, moreCount, onMore, header, fixedHeight,
}: UpNextListProps) {
  const scrollerRef = React.useRef<HTMLDivElement>(null);
  const [sentinel, setSentinel] = React.useState<HTMLButtonElement | null>(null);
  const busy = saving.size > 0;

  // The current row stays in view as J and K move through the queue (the page moves focus to the stage itself).
  // Only the list's own scroll moves: below xl the list sits under the stage, and scrolling the page to the row
  // would carry the clip being reviewed off screen.
  React.useEffect(() => {
    const scroller = scrollerRef.current;
    const row = currentId ? document.getElementById(`upnext-${currentId}`) : null;
    if (!scroller || !row || scroller.scrollHeight <= scroller.clientHeight) return;
    // The scroller is positioned, so offsetTop is measured from its content top.
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    const behavior: ScrollBehavior = reducedMotion() ? 'auto' : 'smooth';
    if (top < scroller.scrollTop) scroller.scrollTo({ top, behavior });
    else if (bottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTo({ top: bottom - scroller.clientHeight, behavior });
  }, [currentId]);

  // Loads the next rows as the end comes near. When the list scrolls on its own (wide screens), it is the
  // observer's root; below that the page scrolls, so the viewport is, with a larger margin. The observer is made
  // again after each step, because a new one reports at once: if the end is still near, more follow at once.
  React.useEffect(() => {
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;
    const scroller = scrollerRef.current;
    const ownScroll = Boolean(fixedHeight && scroller && window.matchMedia?.('(min-width: 1280px)').matches);
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) onMore();
    }, { root: ownScroll ? scroller : null, rootMargin: ownScroll ? '300px 0px' : '600px 0px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [sentinel, fixedHeight, clips.length, onMore]);

  return (
    <div className={cn('surface flex min-w-0 flex-col rounded-lg border border-border', fixedHeight && 'xl:h-[min(max(460px,calc(100vh-360px)),680px)]')}>
      <div className="flex min-h-10 flex-wrap items-center gap-2 border-b border-border px-3 py-1">{header}</div>
      <div ref={scrollerRef} className={cn('relative min-h-0 flex-1', fixedHeight && 'xl:overflow-y-auto')}>
        <ul role="listbox" aria-label="Clips waiting" className="divide-y divide-border/60">
          {clips.map((clip) => {
            const current = clip.id === currentId;
            const isSaving = saving.has(clip.id);
            const canTick = selectable(clip) && !busy;
            const landscape = isLandscapeFormat(clip.outputFormat);
            const score = clip.highlight ? Math.round(clip.highlight.totalScore) : null;
            return (
              <li
                key={clip.id}
                id={`upnext-${clip.id}`}
                role="option"
                aria-selected={current}
                tabIndex={current ? 0 : -1}
                onClick={() => onPick(clip.id)}
                className={cn(
                  'flex h-14 cursor-pointer items-center gap-2 border-l-2 px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                  current ? 'border-l-foreground bg-secondary' : 'border-l-transparent hover:bg-secondary/60',
                  isSaving && 'opacity-40',
                )}
              >
                {selectMode && (
                  // The label is the hit area (44 px on phones); its click must not also pick the row.
                  <label className="-ml-2 flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center md:h-8 md:w-8" onClick={(e) => e.stopPropagation()}>
                    <Checkbox
                      aria-label={`Select ${clip.title}`}
                      checked={selected.has(clip.id)}
                      disabled={!canTick}
                      // The click (not the change) carries Shift, for range select; keyboard Space fires a click too.
                      onClick={(e) => onToggle(clip.id, e.shiftKey)}
                      onChange={() => undefined}
                    />
                  </label>
                )}
                <Thumbnail src={clip.thumbnailUrl ?? clip.sourceVideo?.thumbnailUrl}
                  className={cn('rounded-md object-cover', landscape ? 'h-7 w-[50px]' : 'h-[50px] w-7')} />
                <span className="w-6 shrink-0 font-mono text-xs tabular-nums text-foreground">{score ?? ''}</span>
                <span className="min-w-0 flex-1 truncate text-[13px]">{clip.title}</span>
                {isSaving
                  ? <span className="shrink-0 font-mono text-xs text-muted-foreground">Saving</span>
                  : <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">{Math.round(clip.durationSec)} s</span>}
                {hasProblem(clip) && <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" role="img" aria-label="Needs a check" />}
              </li>
            );
          })}
        </ul>
        {moreCount > 0 && (
          <button ref={setSentinel} type="button" onClick={onMore}
            className="h-10 w-full border-t border-border/60 font-mono text-xs text-muted-foreground hover:text-foreground">
            Show 20 more ({moreCount} waiting)
          </button>
        )}
      </div>
    </div>
  );
}
