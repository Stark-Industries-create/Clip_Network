'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { AuthFrame } from '@/components/auth/AuthShowcase';
import { PasswordInput } from '@/components/auth/PasswordInput';
import { GoogleSignInButton } from '@/components/GoogleSignInButton';
import { TwoFactorStep, type SignedInPayload } from '@/components/auth/TwoFactorStep';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest, type SaasUser, type SaasWorkspace } from '@/lib/saas-types';
import { PosterTitle } from '@/components/brand/Poster';

export default function LoginPage() {
  const router = useRouter();
  const { setSession } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set when the password was right and the account has two-step sign-in: the code step comes next.
  const [challengeToken, setChallengeToken] = useState<string | null>(null);

  async function finishSignIn(data: SignedInPayload) {
    await setSession(data);
    router.push(data.user.onboardingCompleted ? '/dashboard' : '/onboarding');
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await apiRequest<{
      user: SaasUser;
      workspace: SaasWorkspace;
      twoFactorRequired?: boolean;
      challengeToken?: string;
    }>('/api/v1/auth/login', {
      method: 'POST',
      body: { email, password, rememberMe },
    });
    // The button stays busy through a successful sign-in until the next page opens, so it cannot be sent twice.
    if (!res.ok || !res.json.data) {
      setBusy(false);
      setError(
        typeof res.json.error === 'string'
          ? res.json.error
          : 'We couldn’t sign you in. Check your email and password and try again.',
      );
      return;
    }
    if (res.json.data.twoFactorRequired && res.json.data.challengeToken) {
      setBusy(false);
      setPassword('');
      setChallengeToken(res.json.data.challengeToken);
      return;
    }
    try {
      await finishSignIn(res.json.data);
    } catch {
      setBusy(false);
      setError('Your workspace did not open. Reload the page and try again.');
    }
  }

  return (
    <AuthFrame>
        <div className="space-y-6">

          <div className="space-y-1.5">
            <PosterTitle text="Log in to your workspace" className="text-[34px] sm:text-[40px]" />
            <p className="text-xs text-muted-foreground">
              Enter your account email and password to continue.
            </p>
          </div>

          {error && (
            <div id="login-error" role="alert" className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}

          {challengeToken ? (
            <TwoFactorStep
              challengeToken={challengeToken}
              onSignedIn={finishSignIn}
              onCancel={() => { setChallengeToken(null); setError('That sign-in expired or was cancelled. Sign in again.'); }}
            />
          ) : (<>
          <GoogleSignInButton />
          <form onSubmit={onSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                autoComplete="email"
                required
                placeholder="you@agency.com"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? 'login-error' : undefined}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="password">Password</Label>
              <PasswordInput
                id="password"
                autoComplete="current-password"
                required
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? 'login-error' : undefined}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              {/* Under the field, so Tab goes from email straight to password as on most sign-in forms. */}
              <div className="flex justify-end">
                <Link href="/forgot-password" className="text-xs text-primary hover:underline">
                  Forgot password?
                </Link>
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Checkbox
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
              />
              <span>Keep me signed in for 30 days</span>
            </label>

            <Button type="submit" className="w-full" pending={busy}>
              {busy ? 'Signing in...' : 'Log in'}
            </Button>
          </form>
          </>)}

          <p className="text-center text-xs text-muted-foreground">
            Don&apos;t have a workspace?{' '}
            <Link href="/register" className="font-medium text-primary hover:underline">
              Create free account
            </Link>
          </p>
        </div>
    </AuthFrame>
  );
}
