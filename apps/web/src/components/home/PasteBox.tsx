'use client';

import React, { useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { SiteWaitlist } from '@/components/site/SiteWaitlist';
import { MomentPreview } from '@/components/home/MomentPreview';
import { streamLinkProblem, youTubeVideoId } from '@/components/home/stream-links';
import { appHref } from '@/lib/hosts';
import { PENDING_LINK_KEY, withPendingLink } from '@/lib/pending-link';
import { countSiteStep } from '@/lib/site-steps';
import { cn } from '@/lib/utils';

/**
 * Paste a Twitch, Kick or YouTube channel or replay on a public page: it is kept for after sign-up (or
 * sign-in), where onboarding or the dashboard's paste box starts clipping it. Nothing is clipped before an
 * account exists. Links from other sites, and clips that are already short, are caught here first.
 *
 * A YouTube video shows its best moments in place before sign-up is asked for (MomentPreview). `finder` is the free
 * tool page, where every link gets an answer in place, signed in or not.
 */
export function PasteForm({ tone = 'default', finder = false, className }: { tone?: 'default' | 'lime'; finder?: boolean; className?: string }) {
  const id = useId().replace(/:/g, '');
  const router = useRouter();
  const { token } = useAuth();
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ url: string; videoId: string | null } | null>(null);
  const lime = tone === 'lime';
  const next = token ? '/dashboard' : '/register';

  function start(event: React.FormEvent) {
    event.preventDefault();
    const value = link.trim();
    // An empty box is a click on "Get clips free": go on to sign-up, where the link is asked for again.
    if (!value && !finder) { router.push(appHref(next)); return; }
    const problem = streamLinkProblem(value);
    if (problem) { setError(problem); document.getElementById(`${id}-link`)?.focus(); return; }
    // Same host: session storage carries it. Split hosts: the app reads it from ?link= (lib/pending-link.ts).
    try { window.sessionStorage.setItem(PENDING_LINK_KEY, value.slice(0, 300)); } catch { /* still go on */ }
    countSiteStep('LINK_PASTED');
    const videoId = youTubeVideoId(value);
    if (finder || (videoId && !token)) { setPreview({ url: value, videoId }); return; }
    router.push(appHref(withPendingLink(next, value)));
  }

  function reset() {
    setPreview(null);
    setLink('');
    // The box is drawn again first, then takes the focus back.
    window.setTimeout(() => document.getElementById(`${id}-link`)?.focus(), 0);
  }

  if (preview) {
    return (
      <div className={cn('w-full max-w-2xl', className)}>
        <MomentPreview url={preview.url} videoId={preview.videoId} signedIn={Boolean(token)} onReset={reset}
          nextHref={appHref(withPendingLink(next, preview.url))} />
      </div>
    );
  }

  return (
    <div className={cn('w-full max-w-xl space-y-3', className)}>
      <form onSubmit={start} noValidate
        className={cn('flex w-full flex-col gap-2 rounded-lg border bg-card p-2 text-left sm:flex-row', lime ? 'border-black/20 text-foreground' : 'border-foreground/20')}>
        <label htmlFor={`${id}-link`} className="sr-only">Link to a YouTube, Twitch or Kick channel or replay</label>
        {/* 16px on phones, so iOS does not zoom the page when the box is tapped. */}
        <input id={`${id}-link`} value={link} onChange={(e) => { setLink(e.target.value); setError(''); }}
          autoComplete="off" autoCapitalize="none" spellCheck={false} inputMode="url"
          placeholder="Paste a YouTube, Twitch or Kick link"
          aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined}
          className="h-12 w-full shrink-0 rounded-md bg-background px-3 text-base outline-hidden placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring sm:w-auto sm:min-w-0 sm:flex-1 sm:shrink" />
        <Button type="submit" className="h-12 px-6 text-base font-semibold">{finder ? 'Find moments' : token ? 'Clip it' : 'Get clips free'}</Button>
      </form>
      {error
        ? <p id={`${id}-error`} role="alert" className={cn('text-sm font-medium', lime ? 'text-black' : 'text-destructive')}>{error}</p>
        : (finder || !token) && <p className={cn('text-sm', lime ? 'text-black/75' : 'text-muted-foreground')}>{finder ? 'One YouTube video with captions. No account needed.' : '10 free clips a month. No card needed.'}</p>}
    </div>
  );
}

/**
 * The one action every public page offers: paste a link. While the waitlist is on, visitors get its email form
 * instead, reporting the page as `source`.
 */
export function PasteBox({ source, tone = 'default', className }: { source: string; tone?: 'default' | 'lime'; className?: string }) {
  const { token } = useAuth();
  const paste = <PasteForm tone={tone} className={className} />;
  return token ? paste : <SiteWaitlist source={source} tone={tone} className={className} fallback={paste} />;
}
