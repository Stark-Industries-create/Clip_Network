'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PublicNavbar } from '@/components/layout/PublicChrome';
import { apiRequest } from '@/lib/saas-types';
import { PosterTitle } from '@/components/brand/Poster';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [devToken, setDevToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await apiRequest<{ message: string; devResetToken?: string }>(
      '/api/v1/auth/forgot-password',
      { method: 'POST', body: { email } },
    );
    setBusy(false);
    if (!res.ok) {
      setError(
        res.status === 429
          ? 'Too many tries. Wait a few minutes, then try again.'
          : 'We couldn’t send the reset email. Check the address and your connection, then try again.',
      );
      return;
    }
    setSubmitted(true);
    // Only present when the server runs in development/test mode.
    if (res.json.data?.devResetToken) {
      setDevToken(res.json.data.devResetToken);
    }
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <PublicNavbar />
      <main className="mx-auto flex min-h-[calc(100vh-4rem)] max-w-md items-center justify-center px-4 py-12">
        <div className="w-full rounded-lg border border-border bg-card p-6 space-y-5">
          <div className="space-y-1">
            <PosterTitle text="Reset your password" className="text-3xl sm:text-4xl" />
            <p className="text-xs text-muted-foreground">
              Enter your email address and we&apos;ll email you a reset link.
            </p>
          </div>

          {submitted ? (
            <div className="space-y-4">
              <div className="rounded border border-border bg-background p-3 text-xs text-muted-foreground">
                If an account matches <strong className="text-foreground">{email}</strong>, we&apos;ve
                sent a reset link. Check your inbox and spam folder.
              </div>
              {devToken && (
                <div className="rounded border border-primary/50 bg-primary/5 p-3 space-y-2 text-xs">
                  <div className="text-[11px] text-primary">Test mode: reset code</div>
                  <code className="block break-all font-mono text-[11px]">{devToken}</code>
                  <Button size="sm" className="w-full" asChild>
                    <Link href={`/reset-password?token=${encodeURIComponent(devToken)}`}>
                      Continue to reset password
                    </Link>
                  </Button>
                </div>
              )}
              <Button variant="outline" className="w-full" asChild>
                <Link href="/login">Back to Log in</Link>
              </Button>
            </div>
          ) : (
            <form onSubmit={onSubmit} className="space-y-3">
              {error && (
                <div className="rounded border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {error}
                </div>
              )}
              <div className="space-y-1">
                <Label htmlFor="fp-email">Email</Label>
                <Input
                  id="fp-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              <Button type="submit" className="w-full" disabled={busy}>
                {busy ? 'Sending…' : 'Email me a reset link'}

              </Button>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
