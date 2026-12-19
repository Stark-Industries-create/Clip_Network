'use client';

import React, { useCallback, useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { apiRequest } from '@/lib/saas-types';

// GET /api/v1/review/:token (apps/api/src/engines/editing/routes.ts, approval links).
interface ReviewClip {
  workspaceName: string;
  title: string;
  durationSec: number;
  thumbnailUrl: string | null;
  videoUrl: string | null;
  open: boolean;
  decision: 'APPROVED' | 'CHANGES_REQUESTED' | null;
  expiresAt: string;
}

type State =
  | { kind: 'loading' }
  | { kind: 'missing' }
  | { kind: 'error' }
  | { kind: 'ready'; clip: ReviewClip };

/**
 * The page a client opens from an approval link: the clip, and Approve or Ask for changes. No account; the link
 * works once. After a decision the page says what was decided and that the team has been told.
 */
export function ReviewLinkView({ token }: { token: string }) {
  const id = useId().replace(/:/g, '');
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [mode, setMode] = useState<'choose' | 'changes'>('choose');
  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [decided, setDecided] = useState<'APPROVED' | 'CHANGES_REQUESTED' | null>(null);

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    const res = await apiRequest<ReviewClip>(`/api/v1/review/${encodeURIComponent(token)}`);
    if (res.ok && res.json.data) setState({ kind: 'ready', clip: res.json.data });
    else setState({ kind: res.status === 404 ? 'missing' : 'error' });
  }, [token]);

  useEffect(() => { void load(); }, [load]);

  async function decide(decision: 'APPROVED' | 'CHANGES_REQUESTED') {
    if (busy) return;
    setBusy(true);
    setError(null);
    const res = await apiRequest<{ decision: string }>(`/api/v1/review/${encodeURIComponent(token)}/decision`, {
      method: 'POST',
      body: { decision, ...(name.trim() ? { name: name.trim() } : {}), ...(notes.trim() ? { notes: notes.trim() } : {}) },
    });
    setBusy(false);
    if (res.ok) setDecided(decision);
    else setError(typeof res.json.error === 'string' ? res.json.error : 'Could not send your decision. Try again.');
  }

  const clip = state.kind === 'ready' ? state.clip : null;
  const done = decided ?? (clip && !clip.open ? clip.decision : null);

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 pb-10 pt-8">
        {state.kind === 'loading' && (
          <div role="status" aria-label="Loading the clip" className="space-y-4">
            <Skeleton className="mx-auto aspect-[9/16] w-full max-w-[360px] rounded-lg" />
            <Skeleton className="h-6 w-3/4" />
          </div>
        )}

        {state.kind === 'missing' && (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
            <h1 className="font-display text-xl font-semibold">This approval link no longer works</h1>
            <p className="max-w-xs text-sm text-muted-foreground">It expired or was already used. Ask whoever sent it for a new one.</p>
          </div>
        )}

        {state.kind === 'error' && (
          <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
            <h1 className="font-display text-xl font-semibold">Could not load this clip</h1>
            <p className="max-w-xs text-sm text-muted-foreground">Check your connection and try again.</p>
            <Button variant="outline" size="sm" onClick={() => void load()}>Try again</Button>
          </div>
        )}

        {clip && (
          <div className="space-y-5">
            <p className="font-mono text-xs uppercase tracking-wide text-muted-foreground">For approval · {clip.workspaceName}</p>
            {clip.videoUrl ? (
              <video
                src={clip.videoUrl}
                poster={clip.thumbnailUrl ?? undefined}
                controls
                playsInline
                preload="metadata"
                className="mx-auto aspect-[9/16] w-full max-w-[360px] rounded-lg bg-black"
              />
            ) : (
              <div className="mx-auto flex aspect-[9/16] w-full max-w-[360px] items-center justify-center rounded-lg border border-border text-sm text-muted-foreground">
                The video is not available right now.
              </div>
            )}
            <h1 className="font-display text-xl font-semibold leading-snug">{clip.title}</h1>

            {done ? (
              <div role="status" className="rounded-lg border border-border bg-card p-4 text-sm">
                <p className="font-medium">{done === 'APPROVED' ? 'Approved. Thank you.' : 'Your changes were sent.'}</p>
                <p className="mt-1 text-muted-foreground">
                  {done === 'APPROVED' ? `${clip.workspaceName} can see your approval, and the clip goes out as planned.` : `${clip.workspaceName} will make the changes and send it again.`}
                </p>
              </div>
            ) : !clip.open ? (
              <p className="text-sm text-muted-foreground">This clip was already decided by the team.</p>
            ) : (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor={`${id}-name`} className="text-sm font-medium">Your name <span className="font-normal text-muted-foreground">(optional)</span></label>
                  <input id={`${id}-name`} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoComplete="name"
                    className="h-11 w-full rounded-md border border-border bg-card px-3 text-sm" />
                </div>
                {mode === 'changes' && (
                  <div className="space-y-1.5">
                    <label htmlFor={`${id}-notes`} className="text-sm font-medium">What should change?</label>
                    <textarea id={`${id}-notes`} value={notes} maxLength={500} rows={4} onChange={(e) => setNotes(e.target.value)}
                      className="w-full rounded-md border border-border bg-card p-3 text-sm" />
                  </div>
                )}
                {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                {mode === 'choose' ? (
                  <div className="flex flex-wrap gap-2">
                    <Button className="h-11 flex-1" disabled={busy} onClick={() => void decide('APPROVED')}>
                      {busy ? 'Sending…' : 'Approve'}
                    </Button>
                    <Button variant="outline" className="h-11 flex-1" disabled={busy} onClick={() => setMode('changes')}>Ask for changes</Button>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    <Button className="h-11 flex-1" disabled={busy || !notes.trim()} onClick={() => void decide('CHANGES_REQUESTED')}>
                      {busy ? 'Sending…' : 'Send changes'}
                    </Button>
                    <Button variant="ghost" className="h-11" disabled={busy} onClick={() => setMode('choose')}>Back</Button>
                  </div>
                )}
                <p className="text-xs text-muted-foreground">This link works once, until {new Date(clip.expiresAt).toLocaleDateString()}.</p>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
