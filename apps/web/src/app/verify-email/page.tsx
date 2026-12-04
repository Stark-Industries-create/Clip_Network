'use client';

import React, { Suspense, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { CheckCircle2, MailCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PublicNavbar } from '@/components/layout/PublicChrome';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { PosterTitle } from '@/components/brand/Poster';

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-background" />}>
      <VerifyEmailContent />
    </Suspense>
  );
}

function VerifyEmailContent() {
  const params = useSearchParams();
  const { token, user, devVerificationToken, refreshSession, notify } = useAuth();
  // The emailed link carries the code as ?token=...; prefill it so the user only has to click Verify.
  const [tokenInput, setTokenInput] = useState(params.get('token') ?? devVerificationToken ?? '');
  const [busy, setBusy] = useState(false);
  const [verified, setVerified] = useState(Boolean(user?.emailVerified));
  const [error, setError] = useState<string | null>(null);

  async function handleVerify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await apiRequest('/api/v1/auth/verify-email', {
      method: 'POST',
      body: { token: tokenInput.trim() },
    });
    setBusy(false);
    if (res.ok) {
      setVerified(true);
      await refreshSession();
      notify('Email verified.', 'success');
    } else {
      setError(
        res.status === 400
          ? 'That code is wrong or expired. Use the newest email we sent, or tap Resend email.'
          : 'We couldn’t verify your email. Check your connection and try again.',
      );
    }
  }

  async function handleResend() {
    if (!token) return;
    setBusy(true);
    const res = await apiRequest<{ message: string; devVerificationToken?: string }>(
      '/api/v1/auth/resend-verification',
      { method: 'POST', token },
    );
    setBusy(false);
    if (res.ok && res.json.data) {
      if (res.json.data.devVerificationToken) {
        setTokenInput(res.json.data.devVerificationToken);
      }
      notify('We sent a new verification email. Check your inbox and spam folder.', 'success');
      return;
    }
    notify(
      res.status === 429
        ? 'Too many emails requested. Wait a few minutes, then try again.'
        : 'We couldn’t send the email. Check your connection and try again.',
      'error',
    );
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <PublicNavbar />
      <main className="mx-auto flex min-h-[calc(100vh-4rem)] max-w-md items-center justify-center px-4 py-12">
        <div className="w-full rounded-lg border border-border bg-card p-6 space-y-5">
          {verified || user?.emailVerified ? (
            <div className="space-y-4 text-center">
              <CheckCircle2 className="mx-auto h-8 w-8 text-primary" />
              <PosterTitle text="Email verified" className="text-3xl sm:text-4xl" />
              <p className="text-xs text-muted-foreground">
                Your email address is verified and your workspace is ready.
              </p>
              <Button className="w-full" asChild>
                <Link href={user?.onboardingCompleted ? '/dashboard' : '/onboarding'}>
                  Continue to Workspace
                </Link>
              </Button>
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <MailCheck className="h-6 w-6 text-primary" />
                <PosterTitle text="Verify your email" className="text-3xl sm:text-4xl" />
                <p className="text-xs text-muted-foreground">
                  Click the link in the email we sent to{' '}
                  <strong className="text-foreground">{user?.email ?? 'your account'}</strong>, or
                  paste the verification code from it below.
                </p>
              </div>

              {error && (
                <div className="rounded border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {error}
                </div>
              )}

              <form onSubmit={handleVerify} className="space-y-3">
                <div className="space-y-1">
                  <Label htmlFor="vtok">Verification code</Label>
                  <Input
                    id="vtok"
                    required
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder="Paste verification code"
                  />
                </div>
                <Button type="submit" className="w-full" disabled={busy}>
                  {busy ? 'Verifying…' : 'Verify email'}
                </Button>
              </form>

              {token && (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  onClick={handleResend}
                  disabled={busy}
                >
                  Resend email

                </Button>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
