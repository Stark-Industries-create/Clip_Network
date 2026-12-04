'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Clapperboard } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { AuthShowcase } from '@/components/auth/AuthShowcase';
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
    setBusy(false);
    if (!res.ok || !res.json.data) {
      setError(
        typeof res.json.error === 'string'
          ? res.json.error
          : 'We couldn’t sign you in. Check your email and password and try again.',
      );
      return;
    }
    if (res.json.data.twoFactorRequired && res.json.data.challengeToken) {
      setPassword('');
      setChallengeToken(res.json.data.challengeToken);
      return;
    }
    await finishSignIn(res.json.data);
  }

  return (
    <div className="min-h-screen bg-background text-foreground grid lg:grid-cols-12">
      {/* Left panel (desktop): a live clip with its score */}
      <AuthShowcase
        eyebrow="Turn streams into clips and post them to TikTok, Shorts, Reels and X"
        title="Clip it. Check it. Post it."
      >
        <p className="text-xs leading-relaxed text-muted-foreground">
          Every workspace is private to your team, uses secure account connections, and asks for
          your approval before anything posts.
        </p>
      </AuthShowcase>

      {/* Right Focused Form */}
      <div className="lg:col-span-7 flex items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-sm space-y-6">
          <div className="lg:hidden">
            <Link href="/" className="inline-flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-md bg-primary text-primary-foreground">
                <Clapperboard className="h-3.5 w-3.5" />
              </div>
              <span className="font-display text-sm font-semibold">Clip Network</span>
            </Link>
          </div>

          <div className="space-y-1.5">
            <PosterTitle text="Log in to your workspace" className="text-3xl sm:text-4xl" />
            <p className="text-xs text-muted-foreground">
              Enter your account email and password to continue.
            </p>
          </div>

          {error && (
            <div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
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
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="password">Password</Label>
                <Link href="/forgot-password" className="text-xs text-primary hover:underline">
                  Forgot password?
                </Link>
              </div>
              <PasswordInput
                id="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Checkbox
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
              />
              <span>Keep me signed in for 30 days</span>
            </label>

            <Button type="submit" className="w-full" disabled={busy}>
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
      </div>
    </div>
  );
}
