'use client';

import React, { useEffect, useId, useState } from 'react';
import { ArrowRight, Check } from 'lucide-react';
import { useWaitlistMode } from '@/components/auth/WaitlistForm';
import { rememberReferral } from '@/lib/referral';
import { apiRequest } from '@/lib/saas-types';
import { cn } from '@/lib/utils';

/**
 * The private-beta email form on the public site's pages (home and the search landing pages), so a visitor
 * joins where they land instead of being sent to the app first. Each form reports its page as `source`, which
 * the admin waitlist breaks sign-ups down by.
 *
 * While sign-up is open to everyone (the API says the waitlist is off), it shows `fallback` instead, the page's
 * usual sign-up button. The form is drawn before the API answers, because production runs the beta, so the
 * page does not jump.
 */
export function SiteWaitlist({
  source,
  fallback,
  tone = 'default',
  glass = false,
  className,
}: {
  source: string;
  fallback?: React.ReactNode;
  /** `lime` on the solid lime closing bands. */
  tone?: 'default' | 'lime';
  /** See-through box over the home page's clip wall. */
  glass?: boolean;
  className?: string;
}) {
  const id = useId().replace(/:/g, '');
  const mode = useWaitlistMode();
  const [email, setEmail] = useState('');
  const [website, setWebsite] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Keep a friend's invite code from this address for whichever form the visitor uses.
  useEffect(() => { rememberReferral(); }, []);

  if (mode === false && fallback) return <>{fallback}</>;

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const ref = rememberReferral();
    const res = await apiRequest('/api/v1/waitlist', {
      method: 'POST',
      body: { email, source: source.slice(0, 80), ...(website ? { website } : {}), ...(ref ? { ref } : {}) },
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      setError(res?.status === 429 ? 'Too many tries from this network. Wait a few minutes and try again.' : 'Enter a valid email address and try again.');
      return;
    }
    setDone(true);
  }

  const lime = tone === 'lime';
  const box = cn(
    'w-full rounded-xl border p-2 text-left shadow-sm',
    lime ? 'border-black/20 bg-card text-foreground' : glass ? 'border-foreground/10 bg-card/45 backdrop-blur-md' : 'border-border bg-card',
  );

  if (done) {
    return (
      <div role="status" className={cn(box, 'flex min-h-[60px] max-w-xl items-start gap-3 px-3 py-2.5', className)}>
        <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
          <Check aria-hidden className="h-3.5 w-3.5" />
        </span>
        <p className="text-sm leading-snug">
          <span className="font-semibold">You&rsquo;re on the list.</span>{' '}
          <span className="text-muted-foreground">
            We sent your place in line and an invite link to <span className="text-foreground">{email}</span>. Already on
            the list? The link is in our first email.
          </span>
        </p>
      </div>
    );
  }

  return (
    <div className={cn('w-full max-w-xl space-y-2', className)}>
      <form onSubmit={onSubmit} className={cn(box, 'flex flex-col gap-2 sm:flex-row')} aria-describedby={`${id}-note`}>
        <label htmlFor={`${id}-email`} className="sr-only">Email</label>
        <input
          id={`${id}-email`}
          type="email"
          required
          autoComplete="email"
          inputMode="email"
          placeholder="you@channel.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className={cn(
            'h-11 w-full min-w-0 shrink-0 rounded-lg px-3 sm:w-auto sm:flex-1 text-sm outline-hidden focus-visible:ring-2 focus-visible:ring-primary',
            glass ? 'bg-background/55' : 'bg-background',
          )}
        />
        {/* Left empty by people; bots that fill every field are dropped quietly. */}
        <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
          <label htmlFor={`${id}-website`}>Website</label>
          <input id={`${id}-website`} tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
        </div>
        <button
          type="submit"
          disabled={busy}
          className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-70"
        >
          {busy ? 'Adding you…' : 'Join the beta'}
          {!busy && <ArrowRight aria-hidden className="h-4 w-4" />}
        </button>
      </form>
      {error ? (
        <p role="alert" className={cn('text-xs', lime ? 'font-medium text-black' : 'text-destructive')}>{error}</p>
      ) : (
        <p id={`${id}-note`} className={cn('font-mono text-[11px]', lime ? 'text-black/70' : 'text-foreground/75 [text-shadow:0_0_14px_hsl(var(--background)),0_0_4px_hsl(var(--background))]')}>
          Private beta. We email your place in line and an invite link that moves you up.
        </p>
      )}
    </div>
  );
}
