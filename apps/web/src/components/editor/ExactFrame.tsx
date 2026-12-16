'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { API_BASE } from '@/lib/saas-types';
import { friendlyError } from '@/lib/humanize';
import { workspaceHeader } from '@/lib/active-workspace';
import { GIVE_UP_MS, pollDelay } from './exact-frame-poll';

/** Wait this long after a pause or a seek before asking for a frame, so scrubbing does not queue every moment. */
const SETTLE_MS = 350;

type State = { kind: 'idle' } | { kind: 'making' } | { kind: 'shown'; url: string } | { kind: 'failed'; message: string };

/**
 * While the preview is paused, the frame the export would show at that moment, made by the server with the
 * export's own pipeline (`POST /clips/:id/editor/frame`), with the unsaved edits when there are any. It covers the live preview until playback resumes
 * or the time changes.
 */
export function ExactFrame({ clipId, token, time, playing, draft = null }: {
  clipId: string; token: string | null; time: number; playing: boolean;
  /** Unsaved edits (cuts, edited captions) to make the frame with; null for the clip as it is. */
  draft?: unknown;
}) {
  const draftJson = draft ? JSON.stringify(draft) : null;
  const [state, setState] = useState<State>({ kind: 'idle' });
  // Asked for at the frame the playhead rests on (30 fps), so tiny clock jitter does not ask again.
  const frame = Math.round(time * 30);

  useEffect(() => {
    if (playing || !token) return;
    // Aborted when the effect ends (playback resumes, the playhead moves, the edits change or the editor closes),
    // which also cancels a request still on its way so its answer cannot land on the wrong frame.
    const controller = new AbortController();
    const { signal } = controller;
    let objectUrl: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polls = 0;
    // Set when an ask came due while the tab was hidden; the ask is made when the tab is shown again.
    let waitingForView = false;
    // Only time spent asking with the page in view counts towards giving up, so a tab left in the background
    // does not come back to a give-up message for a frame it never asked about.
    let askedMs = 0;
    let inViewSince: number | null = document.hidden ? null : Date.now();
    const elapsed = () => askedMs + (inViewSince === null ? 0 : Date.now() - inViewSince);

    const ask = async (): Promise<void> => {
      if (signal.aborted) return;
      let res: Response;
      try {
        res = await fetch(`${API_BASE}/api/v1/clips/${clipId}/editor/frame`, {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', ...workspaceHeader() },
          body: `{"t":${(frame / 30).toFixed(3)},"draft":${draftJson ?? 'null'}}`,
          signal,
        });
      } catch {
        if (!signal.aborted) setState({ kind: 'failed', message: 'The exact frame could not be loaded.' });
        return;
      }
      if (signal.aborted) return;
      if (res.status === 200) {
        let blob: Blob;
        try {
          blob = await res.blob();
        } catch {
          if (!signal.aborted) setState({ kind: 'failed', message: 'The exact frame could not be loaded.' });
          return;
        }
        if (signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ kind: 'shown', url: objectUrl });
        return;
      }
      if (res.status === 202 && elapsed() < GIVE_UP_MS) {
        setState({ kind: 'making' });
        timer = setTimeout(askWhenInView, pollDelay(polls));
        polls += 1;
        return;
      }
      if (res.status === 202) {
        setState({ kind: 'failed', message: 'The exact frame is taking longer than usual. Pause here again to see it.' });
        return;
      }
      const body = await res.json().catch(() => ({})) as { error?: unknown };
      if (!signal.aborted) setState({ kind: 'failed', message: friendlyError(body.error, 'The exact frame could not be made.') });
    };
    // Nobody sees a hidden tab, so asking then only costs the server; the ask waits until the tab is back.
    const askWhenInView = () => {
      if (signal.aborted) return;
      if (document.hidden) {
        waitingForView = true;
        return;
      }
      void ask();
    };
    const onVisibility = () => {
      if (document.hidden) {
        if (inViewSince !== null) askedMs += Date.now() - inViewSince;
        inViewSince = null;
        return;
      }
      if (inViewSince === null) inViewSince = Date.now();
      if (waitingForView) {
        waitingForView = false;
        void ask();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    timer = setTimeout(askWhenInView, SETTLE_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setState({ kind: 'idle' });
    };
  }, [clipId, token, frame, playing, draftJson]);

  if (state.kind === 'idle') return null;
  return (
    <>
      {state.kind === 'shown' && (
        // eslint-disable-next-line @next/next/no-img-element -- a blob URL from our own API, already the right size
        <img src={state.url} alt="" className="pointer-events-none absolute inset-0 h-full w-full object-cover" />
      )}
      <span className="pointer-events-none absolute right-2 top-2 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-medium text-white">
        {state.kind === 'making' && <><Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Making the exact frame…</>}
        {state.kind === 'shown' && 'Exact frame, as exported'}
        {state.kind === 'failed' && state.message}
      </span>
    </>
  );
}
