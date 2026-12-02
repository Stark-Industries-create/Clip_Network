'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Film, Play } from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

export type DemoProject = {
  id: string; title: string; durationSec: number | null; creator: string; platform: string; clipCount: number; thumbnailUrl: string | null;
};

/**
 * Sample projects for a workspace with no clips yet: finished clips from the samples workspace to watch,
 * edit and schedule while the first real replay is still being clipped. Hidden when none are set up.
 */
export function DemoProjects() {
  const { token } = useAuth();
  const [projects, setProjects] = useState<DemoProject[]>([]);

  useEffect(() => {
    if (!token) return;
    let live = true;
    void apiRequest<DemoProject[]>('/api/v1/demo/projects', { token }).then((res) => {
      if (live && res.ok && res.json.data) setProjects(res.json.data);
    });
    return () => { live = false; };
  }, [token]);

  if (!projects.length) return null;
  return (
    <section aria-labelledby="demo-projects-title">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="demo-projects-title" className="font-display text-base font-semibold">Start from a demo project</h2>
        <p className="text-xs text-muted-foreground">Finished clips to watch, edit and schedule while yours are made.</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {projects.map((p) => (
          <Link
            key={p.id} href={`/demo/${p.id}`}
            className="group flex gap-3 rounded-xl border border-border bg-card p-3 transition-colors hover:border-primary/60"
          >
            <div className="relative aspect-[9/16] w-16 shrink-0 overflow-hidden rounded-md bg-secondary">
              {p.thumbnailUrl
                ? <img src={p.thumbnailUrl} alt="" className="h-full w-full object-cover" />
                : <Film className="absolute inset-0 m-auto h-5 w-5 text-muted-foreground" aria-hidden />}
            </div>
            <div className="flex min-w-0 flex-1 flex-col">
              <p className="line-clamp-2 text-sm font-medium">{p.title}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{p.creator} · {p.clipCount} {p.clipCount === 1 ? 'clip' : 'clips'}</p>
              <span className="mt-auto inline-flex items-center gap-1 pt-2 text-xs font-semibold text-primary">
                <Play className="h-3.5 w-3.5" aria-hidden /> Try it
              </span>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}
