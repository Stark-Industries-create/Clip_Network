'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Film, Play, Scissors } from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { clock } from '@/components/ReplayStart';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';
import { useSharpImage } from '@/lib/thumbnails';

export type DemoProject = {
  id: string; title: string; durationSec: number | null; creator: string; platform: string; clipCount: number; thumbnailUrl: string | null;
};

/** The project's cover frame, or a film icon when there is none or it fails to load (an expired or missing file). */
function DemoCover({ src: original }: { src: string | null }) {
  const { ref, src, failed, onError, onLoad } = useSharpImage(original);
  if (!original || failed) return <Film className="absolute inset-0 m-auto h-7 w-7 text-muted-foreground" aria-hidden />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img ref={ref} src={src ?? undefined} alt="" loading="lazy" onError={onError} onLoad={onLoad} className="h-full w-full object-cover" />;
}

// Phones: a sideways row that snaps card by card. Wider screens: three even columns.
const ROW = 'flex snap-x snap-mandatory gap-4 overflow-x-auto overscroll-x-contain pb-2 [scrollbar-width:thin] md:grid md:grid-cols-3 md:overflow-visible md:pb-0';
const CARD_WIDTH = 'w-[78%] shrink-0 snap-start sm:w-[46%] md:w-auto';

/**
 * Sample projects for a workspace with no clips yet: finished clips from the samples workspace to watch,
 * edit and schedule while the first real replay is still being clipped. Hidden when none are set up.
 *
 * Optional: `id` names the section so the page can scroll to it, and `onLoaded` reports how many samples
 * there are (the dashboard only offers "Try a sample project" when there is at least one).
 */
export function DemoProjects({ id = 'demo-projects', onLoaded }: { id?: string; onLoaded?: (count: number) => void } = {}) {
  const { token } = useAuth();
  // null while the list is still loading, so the row can hold its space with placeholders.
  const [projects, setProjects] = useState<DemoProject[] | null>(null);
  // Kept in a ref: the report-back should not refetch the list when the page passes a new function.
  const onLoadedRef = useRef(onLoaded);
  useEffect(() => { onLoadedRef.current = onLoaded; });

  useEffect(() => {
    if (!token) return;
    let live = true;
    void apiRequest<DemoProject[]>('/api/v1/demo/projects', { token }).then((res) => {
      if (!live) return;
      const list = res.ok && res.json.data ? res.json.data : [];
      setProjects(list);
      onLoadedRef.current?.(list.length);
    });
    return () => { live = false; };
  }, [token]);

  if (projects && !projects.length) return null;
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-24">
      {/* A quiet label: the cards carry the weight, the heading just names the row. */}
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={`${id}-title`} className="text-xs font-mono text-muted-foreground">Start from a demo project</h2>
        <p className="text-xs text-muted-foreground">Finished clips to watch, edit and schedule while yours are made.</p>
      </div>

      {!projects ? (
        <SkeletonRegion label="Loading demo projects" className={ROW}>
          {[0, 1, 2].map((i) => (
            <div key={i} className={CARD_WIDTH}>
              <Skeleton className="aspect-video w-full rounded-xl" />
            </div>
          ))}
        </SkeletonRegion>
      ) : (
        <ul className={ROW}>
          {projects.map((p) => {
            const clips = `${p.clipCount} ${p.clipCount === 1 ? 'clip' : 'clips'}`;
            return (
              <li key={p.id} className={CARD_WIDTH}>
                <Link
                  href={`/demo/${p.id}`}
                  aria-label={`Try the demo project ${p.title}, ${clips}`}
                  className="group block rounded-xl outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                >
                  <div className="relative aspect-video overflow-hidden rounded-xl border border-border bg-secondary shadow-sm transition-all duration-150 ease-out group-hover:-translate-y-0.5 group-hover:border-accent/60 group-hover:shadow-lg motion-reduce:transition-none motion-reduce:group-hover:translate-y-0">
                    <DemoCover src={p.thumbnailUrl} />
                    {/* Bottom fade keeps the title, clip count and pill readable on any thumbnail. */}
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 h-3/4 bg-gradient-to-t from-background/95 via-background/50 to-transparent" aria-hidden />
                    {p.durationSec != null && (
                      <span className="absolute right-2.5 top-2.5 rounded-md bg-background/80 px-1.5 py-0.5 text-xs font-medium tabular-nums text-foreground backdrop-blur-sm">
                        {clock(p.durationSec)}
                      </span>
                    )}
                    <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 p-3">
                      <div className="min-w-0">
                        <p className="line-clamp-1 text-sm font-semibold text-foreground">{p.title}</p>
                        <p className="mt-1 inline-flex max-w-full items-center gap-1 truncate text-xs text-muted-foreground">
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent/15 px-1.5 py-px font-semibold tabular-nums text-foreground">
                            <Scissors className="h-3 w-3 text-accent" aria-hidden /> {clips}
                          </span>
                          <span className="truncate">{p.creator} · {humanize(p.platform)}</span>
                        </p>
                      </div>
                      {/* High-contrast pill in either theme: the foreground colour on the background colour. */}
                      <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-foreground px-3 text-xs font-semibold text-background shadow-md transition-colors duration-150 ease-out group-hover:bg-primary group-hover:text-primary-foreground motion-reduce:transition-none">
                        <Play className="h-3 w-3 fill-current" aria-hidden /> Try it
                      </span>
                    </div>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
