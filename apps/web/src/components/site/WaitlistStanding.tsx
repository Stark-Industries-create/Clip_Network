'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Check, Copy, Share2 } from 'lucide-react';
import { Timecode } from '@/components/brand/Poster';
import { SiteWaitlist } from '@/components/site/SiteWaitlist';
import { appHref } from '@/lib/hosts';
import { inviteLink } from '@/lib/referral';
import { apiRequest } from '@/lib/saas-types';
import { Skeleton } from '@/components/ui/skeleton';

type Standing =
  | { status: 'WAITING'; email: string; referralCode: string; position: number; waiting: number; referrals: number; jump: number }
  | { status: 'APPROVED'; email: string; referralCode: string };

const TOKEN_KEY = 'cn:waitlist-token';

/**
 * Reads the secret from the address's #t= (a fragment, so it never reaches a server log or a Referer header),
 * keeps it for this tab and takes it out of the address bar, so a screenshot or a copied address does not
 * carry it. Opening the page also confirms the email address (see the API's /waitlist/me).
 */
function takeToken(): string | null {
  const match = window.location.hash.match(/(?:^#|&)t=([a-f0-9]{48})/);
  if (match) {
    try { window.sessionStorage.setItem(TOKEN_KEY, match[1]!); } catch { /* still use it once */ }
    window.history.replaceState(null, '', window.location.pathname);
    return match[1]!;
  }
  try { return window.sessionStorage.getItem(TOKEN_KEY); } catch { return null; }
}

export function WaitlistStanding() {
  const [state, setState] = useState<'loading' | 'invalid' | Standing>('loading');

  useEffect(() => {
    const token = takeToken();
    if (!token) { setState('invalid'); return; }
    let alive = true;
    apiRequest<Standing>('/api/v1/waitlist/me', { method: 'POST', body: { token } })
      .then((res) => { if (alive) setState(res.ok && res.json.data ? res.json.data : 'invalid'); })
      .catch(() => { if (alive) setState('invalid'); });
    return () => { alive = false; };
  }, []);

  if (state === 'loading') {
    return (
      <div role="status" aria-live="polite" className="space-y-6">
        <span className="sr-only">Loading your place in line…</span>
        <Skeleton className="h-4 w-40 rounded bg-muted motion-reduce:animate-none" />
        <Skeleton className="h-24 w-56 rounded bg-muted motion-reduce:animate-none" />
        <Skeleton className="h-[148px] border border-border bg-card/60 motion-reduce:animate-none" />
      </div>
    );
  }

  if (state === 'invalid') {
    return (
      <div className="space-y-6">
        <Timecode code="00:00" label="Private beta" />
        <h1 className="font-poster text-5xl text-balance sm:text-6xl">This link does not open your spot.</h1>
        <p className="max-w-lg text-base leading-relaxed text-muted-foreground">
          Open the link in the newest email from Clip Network on this device. Not on the list yet? Join here and we will
          email you your place in line.
        </p>
        <SiteWaitlist source="/waitlist" />
      </div>
    );
  }

  if (state.status === 'APPROVED') {
    return (
      <div className="space-y-6">
        <Timecode code="00:01" label="Private beta" />
        <h1 className="font-poster text-5xl text-balance sm:text-6xl">Your spot is ready.</h1>
        <p className="max-w-lg text-base leading-relaxed text-muted-foreground">
          Create your workspace with <span className="text-foreground">{state.email}</span> to get started.
        </p>
        <Link
          href={appHref('/register')}
          className="inline-flex h-12 items-center rounded-md bg-primary px-6 text-sm font-semibold text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          Create my workspace
        </Link>
      </div>
    );
  }

  return <Waiting standing={state} />;
}

function Waiting({ standing }: { standing: Extract<Standing, { status: 'WAITING' }> }) {
  const link = inviteLink(window.location.origin, standing.referralCode);
  const [copied, setCopied] = useState(false);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const pitch = 'I joined the Clip Network beta: it turns streams into captioned clips and posts the ones you approve. Join with my link:';

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      document.getElementById('invite-link')?.focus();
    }
  }

  const shareButton = 'inline-flex h-10 items-center gap-2 rounded-md border border-border px-4 text-sm font-semibold outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring';

  return (
    <div className="space-y-10">
      <div className="space-y-4">
        <Timecode code="00:01" label="Private beta · You are on the list" />
        <h1 className="sr-only">Your place in line</h1>
        <p className="flex items-baseline gap-3">
          <span className="font-poster text-7xl tabular-nums leading-none sm:text-8xl">#{standing.position.toLocaleString('en-US')}</span>
          <span className="font-mono text-xs text-muted-foreground">of {standing.waiting.toLocaleString('en-US')} waiting</span>
        </p>
        <p className="max-w-lg text-sm leading-relaxed text-muted-foreground">
          We let people in a few at a time, from the front of the line, and email <span className="text-foreground">{standing.email}</span> when
          your spot opens.
        </p>
      </div>

      <section aria-labelledby="invite-title" className="overflow-hidden rounded-lg border border-border bg-card/60">
        <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border px-5 py-3">
          <h2 id="invite-title" className="font-display text-sm font-semibold">Move up the line</h2>
          <p className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {standing.referrals} {standing.referrals === 1 ? 'friend' : 'friends'} joined
          </p>
        </header>
        <div className="space-y-4 p-5">
          <p className="text-sm leading-relaxed text-muted-foreground">
            Each friend who joins with your link and confirms their email moves you up {standing.jump} places.
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <label htmlFor="invite-link" className="sr-only">Your invite link</label>
            <input id="invite-link" readOnly value={link} onFocus={(e) => e.currentTarget.select()}
              className="h-10 w-full min-w-0 shrink-0 rounded-md sm:w-auto sm:flex-1 border border-border bg-background px-3 font-mono text-xs outline-hidden focus-visible:ring-2 focus-visible:ring-primary" />
            <button type="button" onClick={() => void copy()}
              className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
              {copied ? <Check aria-hidden className="h-4 w-4" /> : <Copy aria-hidden className="h-4 w-4" />}
              {copied ? 'Copied' : 'Copy link'}
            </button>
          </div>
          <span aria-live="polite" className="sr-only">{copied ? 'Invite link copied' : ''}</span>
          <div className="flex flex-wrap gap-2">
            <a className={shareButton} target="_blank" rel="noopener noreferrer"
              href={`https://x.com/intent/post?text=${encodeURIComponent(pitch)}&url=${encodeURIComponent(link)}`}>
              Post on X
            </a>
            <a className={shareButton} target="_blank" rel="noopener noreferrer"
              href={`https://www.reddit.com/submit?url=${encodeURIComponent(link)}&title=${encodeURIComponent('Clip Network beta: streams into approved clips')}`}>
              Share on Reddit
            </a>
            {canShare && (
              <button type="button" className={shareButton}
                onClick={() => void navigator.share({ title: 'Clip Network beta', text: pitch, url: link }).catch(() => undefined)}>
                <Share2 aria-hidden className="h-4 w-4" /> More
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
