'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { BrandMark } from '@/components/brand/BrandMark';
import { useAuth } from '@/components/providers/AuthProvider';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { TermsCheckbox } from '@/components/auth/TermsCheckbox';
import { hrefFor } from '@/lib/hosts';
import { apiRequest, type SaasUser } from '@/lib/saas-types';

/**
 * True while a signed-in person has not accepted the current terms: a new Google account, or an account made
 * before the terms last changed. Someone already set up can still reach Settings, to export or delete their
 * account or cancel a plan without accepting.
 */
export function needsTerms(user: Pick<SaasUser, 'termsAccepted' | 'onboardingCompleted'>, pathname: string): boolean {
  if (user.termsAccepted !== false) return false;
  return !(user.onboardingCompleted && pathname.startsWith('/settings'));
}

/** Shown once in place of the app until the person ticks the box. */
export function TermsStep() {
  const { user, token, refreshSession, logout } = useAuth();
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await apiRequest('/api/v1/auth/accept-terms', { method: 'POST', token, body: { termsAccepted: accepted } });
    if (res.ok) await refreshSession();
    else setError('Could not save this. Try again.');
    setBusy(false);
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-4 text-foreground">
      <title>Accept the terms · Clip Network</title>
      <form onSubmit={onSubmit} className="w-full max-w-md space-y-5 rounded-lg border border-border bg-card p-6">
        <BrandMark size={28} />
        <div className="space-y-1.5">
          <h1 className="font-display text-lg font-semibold">Accept the terms to continue</h1>
          <p className="text-sm text-muted-foreground">
            {user?.onboardingCompleted
              ? <>We updated our <Link href={hrefFor('/terms')} target="_blank" className="underline">Terms of Service</Link>. You only do this once.</>
              : 'One last step before your workspace opens.'}
          </p>
        </div>
        {error && <Alert variant="destructive" className="text-xs">{error}</Alert>}
        <TermsCheckbox checked={accepted} onChange={setAccepted} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => void logout()}>Log out</Button>
          <Button type="submit" pending={busy}>Accept</Button>
        </div>
      </form>
    </main>
  );
}
