'use client';

import React, { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PosterTitle } from '@/components/brand/Poster';
import { apiRequest } from '@/lib/saas-types';
import { rememberReferral } from '@/lib/referral';

const ROLES = [
  { value: 'CREATOR', label: 'Creator' },
  { value: 'AGENCY', label: 'Agency or clipper' },
  { value: 'BRAND', label: 'Brand' },
  { value: 'OTHER', label: 'Something else' },
] as const;

// One request per page load, however many forms and bars ask.
let modeRequest: Promise<boolean> | null = null;

function fetchWaitlistMode(): Promise<boolean> {
  modeRequest ??= apiRequest<{ waitlistMode: boolean }>('/api/v1/waitlist/status')
    .then((res) => Boolean(res.ok && res.json.data?.waitlistMode))
    .catch(() => { modeRequest = null; return false; });
  return modeRequest;
}

/** Is sign-up closed for the private beta? `null` while the API answers. */
export function useWaitlistMode(): boolean | null {
  const [mode, setMode] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    void fetchWaitlistMode().then((value) => { if (alive) setMode(value); });
    return () => { alive = false; };
  }, []);
  return mode;
}

/**
 * The private-beta form: an email, an optional name and what kind of team they are. The API answers the
 * same way whether or not the email was already listed, so the success state never reveals who signed up.
 */
export function WaitlistForm({ source = 'register', onHaveAccess }: { source?: string; onHaveAccess?: () => void }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<(typeof ROLES)[number]['value'] | ''>('');
  const [website, setWebsite] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const ref = rememberReferral();
    const res = await apiRequest('/api/v1/waitlist', {
      method: 'POST',
      body: {
        email, ...(name.trim() ? { name: name.trim() } : {}), ...(role ? { role } : {}), source,
        ...(website ? { website } : {}), ...(ref ? { ref } : {}),
      },
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      setError(res?.status === 429 ? 'Too many tries from this network. Wait a few minutes and try again.' : 'Enter a valid email address and try again.');
      return;
    }
    setDone(true);
  }

  if (done) {
    return (
      <div className="space-y-4 text-center" role="status">
        <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-primary text-primary-foreground">
          <Check className="h-5 w-5" />
        </span>
        <PosterTitle text="You're on the list" className="text-[32px] sm:text-[38px]" />
        <p className="text-sm text-muted-foreground">
          We sent your place in line and an invite link to <span className="font-medium text-foreground">{email}</span>. Already on the list? The link is in our first email. We&rsquo;ll email again when your spot opens.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <p className="font-mono text-[11px] text-primary">Private beta</p>
        <PosterTitle text="Join the waitlist" className="text-[34px] sm:text-[40px]" />
        <p className="text-xs text-muted-foreground">
          We&rsquo;re letting teams in a few at a time while we test on real channels. Leave your email and we&rsquo;ll send you an invite.
        </p>
      </div>

      {error && (
        <div role="alert" className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      )}

      <form onSubmit={onSubmit} className="space-y-3">
        <div className="space-y-1">
          <Label htmlFor="wl-email">Email</Label>
          <Input id="wl-email" type="email" required autoComplete="email" placeholder="alex@agency.com" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="wl-name">Name <span className="text-muted-foreground">(optional)</span></Label>
          <Input id="wl-name" autoComplete="name" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <fieldset className="space-y-1.5">
          <legend className="text-sm font-medium">You are <span className="text-muted-foreground">(optional)</span></legend>
          <div className="grid grid-cols-2 gap-1.5">
            {ROLES.map((r) => (
              <label
                key={r.value}
                className={`flex cursor-pointer items-center justify-center rounded-md border px-2 py-2 text-xs font-medium transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring ${
                  role === r.value ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:text-foreground'
                }`}
              >
                <input type="radio" name="wl-role" value={r.value} checked={role === r.value} onChange={() => setRole(r.value)} className="sr-only" />
                {r.label}
              </label>
            ))}
          </div>
        </fieldset>
        {/* Left empty by people; bots that fill every field are dropped quietly. */}
        <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
          <label htmlFor="wl-website">Website</label>
          <input id="wl-website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
        </div>
        <Button type="submit" className="w-full" disabled={busy}>
          {busy ? 'Adding you…' : 'Join the waitlist'}
        </Button>
        <p className="text-center text-[11px] text-muted-foreground">
          One email when your spot opens. No newsletter.
        </p>
      </form>

      {onHaveAccess && (
        <p className="text-center text-xs text-muted-foreground">
          Got an invite email?{' '}
          <button type="button" onClick={onHaveAccess} className="font-medium text-primary hover:underline">
            Create your account
          </button>
        </p>
      )}
    </div>
  );
}
