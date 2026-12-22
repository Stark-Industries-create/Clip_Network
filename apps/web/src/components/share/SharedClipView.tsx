'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { VideoPlayer } from '@/components/ui/video-player';
import { apiRequest } from '@/lib/saas-types';
import { siteHref } from '@/lib/hosts';

/** What GET /api/v1/share/:token answers: the clip's public details only. */
export interface SharedClip {
  title: string;
  durationSec: number;
  creatorName: string;
  workspaceName: string;
  /** The sharing workspace's public invite code; sign-ups from this page are credited to it. */
  inviteCode?: string | null;
  /** Signed for a few minutes; null when the install keeps media locally or the video was removed. */
  mediaUrl: string | null;
}

type State = { kind: 'loading' } | { kind: 'missing' } | { kind: 'error' } | { kind: 'ready'; clip: SharedClip };

/** Home, tagged as coming from a shared clip and, when known, carrying the sharer's invite code. */
function homeHref(inviteCode?: string | null) {
  const ref = inviteCode && /^[A-Z2-9]{4,16}$/.test(inviteCode) ? `&ref=${inviteCode}` : '';
  return siteHref(`/?utm_source=shared-clip${ref}`);
}

function formatDuration(sec: number) {
  const total = Math.max(0, Math.round(sec));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * The public page for one shared clip. Works signed out: the request carries no token, and the API answers
 * only the title, length, names and a short-lived video link. The video link is fetched in the browser each
 * time the page opens, so it is always fresh.
 */
export function SharedClipView({ token }: { token: string }) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [videoReady, setVideoReady] = useState(false);

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    setVideoReady(false);
    const res = await apiRequest<SharedClip>(`/api/v1/share/${encodeURIComponent(token)}`);
    if (res.ok && res.json.data) setState({ kind: 'ready', clip: res.json.data });
    else setState({ kind: res.status === 404 ? 'missing' : 'error' });
  }, [token]);

  useEffect(() => { void load(); }, [load]);

  const home = homeHref(state.kind === 'ready' ? state.clip.inviteCode : null);
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 pb-10 pt-8">
        {state.kind === 'loading' && (
          <div role="status" aria-label="Loading the clip" className="space-y-4">
            <Skeleton className="mx-auto aspect-[9/16] w-full max-w-[360px] rounded-lg" />
            <Skeleton className="h-6 w-3/4" />
            <Skeleton className="h-4 w-1/3" />
          </div>
        )}

        {state.kind === 'missing' && (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
            <h1 className="font-display text-xl font-semibold">This clip is no longer shared</h1>
            <p className="max-w-xs text-sm text-muted-foreground">
              Whoever shared it turned the link off, or the clip was changed. Ask them for a new link.
            </p>
          </div>
        )}

        {state.kind === 'error' && (
          <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
            <h1 className="font-display text-xl font-semibold">Could not load this clip</h1>
            <p className="max-w-xs text-sm text-muted-foreground">Check your connection and try again.</p>
            <Button variant="outline" size="sm" onClick={() => void load()}>Try again</Button>
          </div>
        )}

        {state.kind === 'ready' && (
          <article className="space-y-4">
            <div className="relative mx-auto w-full max-w-[360px] overflow-hidden rounded-lg border border-border bg-black" style={{ aspectRatio: '9 / 16' }}>
              {state.clip.mediaUrl ? (
                <>
                  <VideoPlayer
                    className="absolute inset-0 h-full w-full"
                    src={state.clip.mediaUrl}
                    playsInline
                    preload="metadata"
                    onLoadedData={() => setVideoReady(true)}
                    onCanPlay={() => setVideoReady(true)}
                  />
                  {!videoReady && (
                    <div role="status" className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 text-xs text-white/80">
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                      Loading the video
                    </div>
                  )}
                </>
              ) : (
                <p className="absolute inset-0 flex items-center justify-center px-6 text-center text-xs text-white/80">
                  The video is not available right now. Try again later.
                </p>
              )}
            </div>
            <header className="space-y-1">
              <h1 className="font-display text-lg font-semibold leading-snug">{state.clip.title}</h1>
              <p className="text-sm text-muted-foreground">
                by {state.clip.creatorName}
                <span className="font-mono text-xs"> · {formatDuration(state.clip.durationSec)}</span>
              </p>
              <p className="text-xs text-muted-foreground">Shared by {state.clip.workspaceName}</p>
            </header>
          </article>
        )}
      </main>

      <footer className="border-t border-border surface">
        <div className="mx-auto flex w-full max-w-md flex-wrap items-center justify-between gap-3 px-4 py-4">
          <a href={home} className="text-xs text-muted-foreground hover:text-foreground">
            Made with <span className="font-medium text-foreground">Clip Network</span>
          </a>
          <Button asChild size="sm">
            <a href={home}>Make clips from your streams</a>
          </Button>
        </div>
      </footer>
    </div>
  );
}
