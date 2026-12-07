'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { API_BASE } from '@/lib/saas-types';
import { friendlyError } from '@/lib/humanize';
import { workspaceHeader } from '@/lib/active-workspace';

/** Wait this long after a pause or a seek before asking for a frame, so scrubbing does not queue every moment. */
const SETTLE_MS = 350;
const POLL_MS = 600;
/** A new length may need its part of the recording fetched first, which can take a minute or more. */
const GIVE_UP_MS = 120_000;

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
    let cancelled = false;
    let objectUrl: string | null = null;
    const started = Date.now();
    const ask = async (): Promise<void> => {
      if (cancelled) return;
      let res: Response;
      try {
        res = await fetch(`${API_BASE}/api/v1/clips/${clipId}/editor/frame`, {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', ...workspaceHeader() },
          body: `{"t":${(frame / 30).toFixed(3)},"draft":${draftJson ?? 'null'}}`,
        });
      } catch {
        if (!cancelled) setState({ kind: 'failed', message: 'The exact frame could not be loaded.' });
        return;
      }
      if (cancelled) return;
      if (res.status === 200) {
        const blob = await res.blob();
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ kind: 'shown', url: objectUrl });
        return;
      }
      if (res.status === 202 && Date.now() - started < GIVE_UP_MS) {
        setState({ kind: 'making' });
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        return ask();
      }
      if (res.status === 202) {
        if (!cancelled) setState({ kind: 'failed', message: 'The exact frame is taking longer than usual. Pause here again to see it.' });
        return;
      }
      const body = await res.json().catch(() => ({})) as { error?: unknown };
      if (!cancelled) setState({ kind: 'failed', message: friendlyError(body.error, 'The exact frame could not be made.') });
    };
    const timer = setTimeout(() => void ask(), SETTLE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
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
      <span className="pointer-events-none absolute right-2 top-2 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-white">
        {state.kind === 'making' && <><Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Making the exact frame…</>}
        {state.kind === 'shown' && 'Exact frame, as exported'}
        {state.kind === 'failed' && state.message}
      </span>
    </>
  );
}
