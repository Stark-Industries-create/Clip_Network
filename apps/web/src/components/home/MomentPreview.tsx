'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { watchAt } from '@/components/site/watch-at';
import { apiRequest } from '@/lib/saas-types';
import { countSiteStep } from '@/lib/site-steps';
import { formatClock } from './stream-links';

// POST /api/v1/public/moments (apps/api/src/public-moments-routes.ts).
interface Moment { startSec: number; endSec: number; transcript: string }
type Answer =
  | { supported: false; platform: string }
  | { supported: true; platform: 'YOUTUBE'; videoUrl: string; moments: Moment[]; reason: 'NO_CAPTIONS' | null };

type State =
  | { kind: 'reading' }
  | { kind: 'found'; videoUrl: string; moments: Moment[] }
  | { kind: 'none'; title: string; detail: string };

const NO_CAPTIONS: State = {
  kind: 'none', title: 'No English captions on this video',
  detail: 'In your account we listen to the audio instead, so it can still be clipped.',
};
const NOT_READ: State = {
  kind: 'none', title: 'We could not read this one here',
  detail: 'Your link is kept. Your account looks at the full video, not only its captions.',
};
const NEEDS_ACCOUNT: State = {
  kind: 'none', title: 'This link needs an account',
  detail: 'Here we can read one YouTube video at a time. Your account also takes channels, and Twitch and Kick replays.',
};

/** The video's own picture. YouTube answers a missing large one with a small grey image, so that falls back. */
function VideoPicture({ videoId }: { videoId: string }) {
  const [size, setSize] = useState<'hq720' | 'mqdefault'>('hq720');
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a picture of the pasted video, not a site asset
    <img src={`https://i.ytimg.com/vi/${videoId}/${size}.jpg`} alt="" referrerPolicy="no-referrer"
      onLoad={(e) => { if (size === 'hq720' && e.currentTarget.naturalWidth <= 120) setSize('mqdefault'); }}
      onError={() => setSize('mqdefault')}
      className="aspect-video w-full rounded-md bg-muted object-cover" />
  );
}

/**
 * What we found in the pasted video, before asking for an account: up to three real moments from its captions.
 * Signing up never has to wait for it, and when nothing can be read here the link still carries on to the account.
 */
export function MomentPreview({ url, videoId, nextHref, signedIn, onReset }: {
  url: string;
  /** Null for a channel or a Twitch or Kick link, which cannot be read without an account. */
  videoId: string | null;
  nextHref: string;
  signedIn: boolean;
  onReset: () => void;
}) {
  const [state, setState] = useState<State>(videoId ? { kind: 'reading' } : NEEDS_ACCOUNT);
  const headingRef = useRef<HTMLParagraphElement>(null);

  // The form this replaces held the focus, so keyboard and screen-reader users land on the result.
  useEffect(() => { headingRef.current?.focus({ preventScroll: true }); }, []);

  useEffect(() => {
    if (!videoId) return;
    let live = true;
    void apiRequest<Answer>('/api/v1/public/moments', { method: 'POST', body: { url } })
      .then((res) => {
        if (!live) return;
        const answer = res.ok ? res.json.data : undefined;
        if (!answer?.supported) setState(NOT_READ);
        else if (!answer.moments.length) setState(NO_CAPTIONS);
        else { setState({ kind: 'found', videoUrl: answer.videoUrl, moments: answer.moments }); countSiteStep('MOMENTS_SHOWN'); }
      })
      .catch(() => { if (live) setState(NOT_READ); });
    return () => { live = false; };
  }, [url, videoId]);

  const reading = state.kind === 'reading';
  const title = reading ? 'Looking for the best moments'
    : state.kind === 'found' ? `${state.moments.length} ${state.moments.length === 1 ? 'moment' : 'moments'} worth clipping` : state.title;
  const detail = reading ? 'We are reading the captions. This can take up to a minute.'
    : state.kind === 'found' ? 'Found in the captions. Your account checks the sound and picture too.' : state.detail;

  return (
    <div className="w-full rounded-lg border border-foreground/20 bg-card p-4 text-left text-foreground sm:p-5">
      <div className={videoId ? 'grid grid-cols-[112px_minmax(0,1fr)] items-center gap-4 sm:grid-cols-[200px_minmax(0,1fr)]' : undefined}>
        {videoId && <VideoPicture videoId={videoId} />}
        <div role="status" className="space-y-1">
          <p ref={headingRef} tabIndex={-1} className="text-lg font-semibold outline-hidden">{title}</p>
          <p className="text-sm text-muted-foreground">{detail}</p>
        </div>
      </div>

      {reading && (
        <div aria-hidden className="mt-4 divide-y divide-border border-y border-border">
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex gap-4 py-4"><Skeleton className="h-4 w-12 shrink-0" /><Skeleton className="h-4 w-full" /></div>
          ))}
        </div>
      )}

      {state.kind === 'found' && (
        <ol className="mt-4 divide-y divide-border border-y border-border">
          {state.moments.map((moment) => (
            <li key={moment.startSec}>
              <a href={watchAt(state.videoUrl, moment.startSec)} target="_blank" rel="noopener noreferrer"
                className="group flex min-h-11 gap-4 py-3 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
                <span className="w-12 shrink-0 font-mono text-sm leading-6 tabular-nums underline decoration-foreground/30 underline-offset-4 group-hover:decoration-foreground">
                  <span className="sr-only">Watch from </span>{formatClock(moment.startSec)}
                </span>
                <span className="line-clamp-2 min-w-0 text-sm leading-6">“{moment.transcript}”</span>
              </a>
            </li>
          ))}
        </ol>
      )}

      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
        <Button asChild variant={reading ? 'outline' : 'default'} className="h-12 px-6 text-base font-semibold">
          <Link href={nextHref}>{signedIn ? (videoId ? 'Clip this video' : 'Clip it') : reading ? 'Skip to sign-up' : videoId ? 'Clip this video free' : 'Get clips free'}</Link>
        </Button>
        <Button type="button" variant="ghost" className="h-12 px-4" onClick={onReset}>Use another link</Button>
      </div>
      {!signedIn && <p className="mt-3 text-sm text-muted-foreground">10 free clips a month. No card needed.</p>}
    </div>
  );
}
