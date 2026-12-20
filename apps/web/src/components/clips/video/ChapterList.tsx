'use client';

import React, { useState } from 'react';
import { ChevronDown, ExternalLink, Loader2 } from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { sourceLinkAt } from '@/components/clips/MomentCard';
import { clock } from '@/components/ReplayStart';
import { apiRequest } from '@/lib/saas-types';

/** One topic of the recording (GET /api/v1/replays/:id/chapters). */
interface Chapter { startSec: number; endSec: number; opening: string; clips: number }

/**
 * The recording's chapters, each named by its own first sentence and counted against the clips made from it, so a
 * long recording shows what it covers and which parts have no clip yet. Loaded when opened.
 */
export function ChapterList({ videoId, videoUrl }: { videoId: string; videoUrl: string | null }) {
  const { token } = useAuth();
  const [chapters, setChapters] = useState<Chapter[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);

  async function load() {
    if (!token || loading || chapters) return;
    setLoading(true);
    setFailed(false);
    const res = await apiRequest<{ chapters: Chapter[] }>(`/api/v1/replays/${encodeURIComponent(videoId)}/chapters`, { token }).catch(() => null);
    setLoading(false);
    if (res?.ok && res.json.data) setChapters(res.json.data.chapters);
    else setFailed(true);
  }

  return (
    <details className="group/chapters rounded-lg border border-border" onToggle={(event) => { if ((event.target as HTMLDetailsElement).open) void load(); }}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-lg px-4 py-2.5 text-sm outline-none hover:bg-secondary/40 focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1 truncate font-medium">Chapters</span>
        {chapters && <span className="text-xs text-muted-foreground tabular-nums">{chapters.length}</span>}
        <ChevronDown aria-hidden className="h-4 w-4 text-muted-foreground transition-transform group-open/chapters:rotate-180 motion-reduce:transition-none" />
      </summary>
      <div className="border-t border-border p-4 text-sm">
        {loading && <p role="status" className="flex items-center gap-2 text-muted-foreground"><Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" /> Reading the recording…</p>}
        {failed && (
          <p className="text-muted-foreground">
            The chapters could not be loaded. <button type="button" className="font-medium text-primary underline underline-offset-2" onClick={() => void load()}>Try again</button>
          </p>
        )}
        {chapters?.length === 0 && <p className="text-muted-foreground">Chapters appear once the recording has been read.</p>}
        {chapters && chapters.length > 0 && (
          <ol className="space-y-3">
            {chapters.map((chapter) => (
              <li key={chapter.startSec} className="flex items-start gap-3">
                <span className="w-24 shrink-0 font-mono text-xs tabular-nums text-muted-foreground">{clock(chapter.startSec)}–{clock(chapter.endSec)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block [overflow-wrap:anywhere]">“{chapter.opening}”</span>
                  <span className={chapter.clips ? 'text-xs text-muted-foreground' : 'text-xs text-warning'}>
                    {chapter.clips ? `${chapter.clips} ${chapter.clips === 1 ? 'clip' : 'clips'}` : 'No clip from this part yet'}
                  </span>
                </span>
                {videoUrl && (
                  <a href={sourceLinkAt(videoUrl, chapter.startSec)} target="_blank" rel="noreferrer" aria-label={`Watch from ${clock(chapter.startSec)} on the platform`}
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground">
                    <ExternalLink aria-hidden className="h-4 w-4" />
                  </a>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>
    </details>
  );
}
