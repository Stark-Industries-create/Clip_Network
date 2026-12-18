'use client';

import React, { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { SiteWaitlist } from '@/components/site/SiteWaitlist';
import { apiRequest } from '@/lib/saas-types';

// POST /api/v1/public/moments (apps/api/src/public-moments-routes.ts).
interface Moment { startSec: number; endSec: number; transcript: string }
type Answer =
  | { supported: false; platform: string }
  | { supported: true; platform: 'YOUTUBE'; videoUrl: string; moments: Moment[]; reason: 'NO_CAPTIONS' | null };

type State =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; answer: Answer };

const PLATFORM_NAMES: Record<string, string> = { TWITCH: 'Twitch', KICK: 'Kick', YOUTUBE: 'YouTube' };

function clock(sec: number) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/**
 * The public moment finder: paste a replay link, see its strongest moments with no account. YouTube videos are read
 * from their captions on the server; Twitch and Kick need the full audio analysis, which is behind sign-up.
 */
export function MomentFinder() {
  const id = useId().replace(/:/g, '');
  const [url, setUrl] = useState('');
  const [state, setState] = useState<State>({ kind: 'idle' });

  async function find(event: React.FormEvent) {
    event.preventDefault();
    if (!url.trim() || state.kind === 'busy') return;
    setState({ kind: 'busy' });
    const res = await apiRequest<Answer>('/api/v1/public/moments', { method: 'POST', body: { url: url.trim() } });
    if (res.ok && res.json.data) setState({ kind: 'done', answer: res.json.data });
    else setState({ kind: 'error', message: typeof res.json.error === 'string' ? res.json.error : 'That did not work. Try again in a minute.' });
  }

  const answer = state.kind === 'done' ? state.answer : null;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <form onSubmit={(e) => void find(e)} className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 basis-72 space-y-1.5">
          <label htmlFor={`${id}-url`} className="text-sm font-medium">Replay link</label>
          <input
            id={`${id}-url`}
            type="url"
            inputMode="url"
            required
            maxLength={500}
            placeholder="https://www.youtube.com/watch?v=..."
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            className="h-11 w-full rounded-md border border-border bg-card px-3 font-mono text-[13px]"
          />
        </div>
        <Button type="submit" className="h-11" disabled={state.kind === 'busy'}>
          {state.kind === 'busy' ? 'Reading the stream…' : 'Find moments'}
        </Button>
      </form>

      <div aria-live="polite" className="space-y-4">
        {state.kind === 'error' && <p role="alert" className="text-sm text-destructive">{state.message}</p>}

        {answer && !answer.supported && (
          <div className="rounded-lg border border-border bg-card p-5">
            <p className="font-medium">{PLATFORM_NAMES[answer.platform] ?? 'This'} replays are found from the audio and the chat.</p>
            <p className="mt-1 text-sm text-muted-foreground">
              That full analysis runs in your workspace. Join the beta and paste this link there; the free plan covers it.
              Here, without an account, only YouTube videos with captions can be read.
            </p>
          </div>
        )}

        {answer?.supported && answer.moments.length === 0 && (
          <div className="rounded-lg border border-border bg-card p-5">
            <p className="font-medium">This video has no captions yet.</p>
            <p className="mt-1 text-sm text-muted-foreground">
              YouTube adds them some minutes after a stream ends. In your workspace, a video without captions is transcribed instead.
            </p>
          </div>
        )}

        {answer?.supported && answer.moments.length > 0 && (
          <ol className="space-y-3">
            {answer.moments.map((moment, index) => (
              <li key={`${moment.startSec}-${index}`} className="rounded-lg border border-border bg-card p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-mono text-xs uppercase tracking-wide text-muted-foreground">
                    Moment {index + 1} · {clock(moment.startSec)} to {clock(moment.endSec)}
                  </span>
                  <a
                    href={`${answer.videoUrl}&t=${Math.floor(moment.startSec)}s`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sm underline underline-offset-4"
                  >
                    Watch on YouTube
                  </a>
                </div>
                <p className="mt-2 text-sm leading-relaxed">“{moment.transcript}”</p>
              </li>
            ))}
          </ol>
        )}

        {answer && (
          <div className="rounded-lg border border-border p-5">
            <p className="font-medium">Get these as captioned vertical clips.</p>
            <p className="mb-3 mt-1 text-sm text-muted-foreground">
              Clip Network cuts every moment it finds, captions it and posts it for you. Join the beta to start.
            </p>
            <SiteWaitlist source="/moment-finder#result" />
          </div>
        )}
      </div>
    </div>
  );
}
