'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check, Link2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { AuthFrame } from '@/components/auth/AuthShowcase';
import { PasswordInput } from '@/components/auth/PasswordInput';
import { GoogleSignInButton } from '@/components/GoogleSignInButton';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest, type SaasUser, type SaasWorkspace } from '@/lib/saas-types';
import { checkoutHref, parsePlanParam, rememberPlan, takePendingPlan, type PaidPlan } from '@/lib/upgrade';
import { PosterTitle } from '@/components/brand/Poster';
import { useWaitlistMode, WaitlistForm } from '@/components/auth/WaitlistForm';
import { hrefFor } from '@/lib/hosts';
import { countSiteStep } from '@/lib/site-steps';
import { capturePendingLinkFromUrl, PENDING_LINK_KEY } from '@/lib/pending-link';
import { Alert } from '@/components/ui/alert';

export default function RegisterPage() {
  const router = useRouter();
  const { setSession, notify } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  // A paid plan picked on the pricing page (/register?plan=pro): its checkout opens right after sign-up.
  // Kept in session storage too, so "Sign up with Google" carries it through the sign-in.
  const [plan, setPlan] = useState<PaidPlan | null>(null);
  // The link pasted on the site before sign-up, shown back so people see it was kept.
  const [pendingLink, setPendingLink] = useState<string | null>(null);
  useEffect(() => {
    setHydrated(true);
    countSiteStep('SIGNUP_OPENED');
    capturePendingLinkFromUrl();
    try { setPendingLink(window.sessionStorage.getItem(PENDING_LINK_KEY)); } catch { /* storage blocked */ }
    const params = new URLSearchParams(window.location.search);
    const picked = parsePlanParam(params.get('plan'));
    if (picked) { setPlan(picked); rememberPlan(picked); }
    // The approval email links here with ?email=, so the account form opens straight away, pre-filled.
    const invitedEmail = params.get('email');
    if (invitedEmail) { setEmail(invitedEmail.slice(0, 180)); setShowAccountForm(true); }
    if (params.get('invite')) setShowAccountForm(true);
  }, []);
  // Private beta: sign-up shows the waitlist unless this person has an invite.
  const waitlistMode = useWaitlistMode();
  const [showAccountForm, setShowAccountForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasMinLen = password.length >= 8;
  const hasLetter = /[A-Za-z]/.test(password);
  const hasNumber = /[0-9]/.test(password);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!hasMinLen || !hasLetter || !hasNumber) {
      setError('Password must be at least 8 characters and include a letter and a number.');
      return;
    }
    setBusy(true);
    setError(null);
    const res = await apiRequest<{
      token: string;
      user: SaasUser;
      workspace: SaasWorkspace;
      devVerificationToken?: string;
    }>('/api/v1/auth/register', {
      method: 'POST',
      body: {
        name,
        email,
        password,
        termsAccepted,
      },
    });
    // On success the button stays busy until the next page opens, so the sign-up cannot be sent twice.
    if (res.json.errorCode === 'WAITLIST_ONLY') {
      setBusy(false);
      setShowAccountForm(false);
      notify('That email is not approved yet. Join the waitlist and we will email you.', 'info');
      return;
    }
    if (!res.ok || !res.json.data) {
      setBusy(false);
      setError(
        typeof res.json.error === 'string'
          ? res.json.error
          : 'We couldn’t create your account. Check each field and try again.',
      );
      return;
    }
    try {
      await setSession(res.json.data);
    } catch {
      setBusy(false);
      setError('Your account was created, but your workspace did not open. Log in to continue.');
      return;
    }
    notify('Your workspace is ready.', 'success');
    const chosen = takePendingPlan() ?? plan;
    router.push(chosen ? checkoutHref(chosen) : '/onboarding');
  }

  if (waitlistMode && !showAccountForm) {
    return (
      <AuthFrame>
        <WaitlistForm source="register" onHaveAccess={() => setShowAccountForm(true)} />
        <p className="mt-5 text-center text-xs text-muted-foreground">
          Already have an account?{' '}
          <Link href="/login" className="font-medium text-primary hover:underline">Log in</Link>
        </p>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame>
        <div className="space-y-5">
          <div className="space-y-2">
            <PosterTitle text="Create your free account" className="text-[34px] sm:text-[40px]" />
            <p className="text-sm text-muted-foreground">
              {plan
                ? `You picked ${plan.charAt(0)}${plan.slice(1).toLowerCase()}. Checkout opens once your account is created.`
                : '10 clips a month. No card needed.'}
            </p>
            {pendingLink && !plan && (
              <p className="flex items-center gap-2 border-y border-border py-3 text-sm">
                <Link2 className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="shrink-0 text-muted-foreground">Next, we clip</span>
                <span className="min-w-0 truncate font-medium">{pendingLink.replace(/^https?:\/\/(www\.)?/i, '')}</span>
              </p>
            )}
          </div>

          {error && (
            <Alert id="register-error" variant="destructive" className="text-xs">
              {error}
            </Alert>
          )}

          <GoogleSignInButton
            label="Sign up with Google"
            note={<>This also accepts the <Link href={hrefFor('/terms')} className="underline">Terms</Link> and <Link href={hrefFor('/privacy')} className="underline">Privacy Policy</Link>.</>}
          />
          <form onSubmit={onSubmit} className="space-y-3.5">
            <fieldset disabled={!hydrated} className="space-y-3 min-w-0">
              <div className="space-y-1">
                <Label htmlFor="name">Name</Label>
                <Input id="name" required autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
              </div>

              <div className="space-y-1">
                <Label htmlFor="email">Email</Label>
                <Input id="email" type="email" required autoComplete="email" placeholder="you@example.com" aria-invalid={error ? true : undefined} aria-describedby={error ? 'register-error' : undefined} value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>

              <div className="space-y-1">
                <Label htmlFor="pw">Password</Label>
                <PasswordInput id="pw" required autoComplete="new-password" aria-describedby="pw-hints" value={password} onChange={(e) => setPassword(e.target.value)} />
                {/* Each rule shows a tick when met, not only a colour change, and says so to screen readers. */}
                <ul id="pw-hints" className="flex flex-wrap gap-x-4 gap-y-1 pt-1 font-mono text-xs">
                  <PasswordRule met={hasMinLen} label="8+ characters" />
                  <PasswordRule met={hasLetter} label="1 letter" />
                  <PasswordRule met={hasNumber} label="1 number" />
                </ul>
              </div>

              <label htmlFor="terms" className="flex items-start gap-2 text-xs text-muted-foreground pt-1">
                <Checkbox
                  id="terms"
                  required
                  checked={termsAccepted}
                  onChange={(e) => setTermsAccepted(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  I accept the <Link href={hrefFor('/terms')} className="underline">Terms of Service</Link> and{' '}
                  <Link href={hrefFor('/privacy')} className="underline">Privacy Policy</Link>.
                </span>
              </label>

              <Button type="submit" className="h-11 w-full" pending={busy}>
                {busy ? 'Creating account…' : 'Create account'}
              </Button>
            </fieldset>
          </form>

          <p className="text-center text-xs text-muted-foreground">
            Already have an account?{' '}
            <Link href="/login" className="font-medium text-primary hover:underline">
              Log in
            </Link>
          </p>
        </div>
    </AuthFrame>
  );
}

function PasswordRule({ met, label }: { met: boolean; label: string }) {
  return (
    <li className={met ? 'inline-flex items-center gap-1 text-foreground' : 'inline-flex items-center gap-1 text-muted-foreground'}>
      {met
        ? <Check className="h-3.5 w-3.5" aria-hidden />
        : <span className="inline-block h-1.5 w-1.5 rounded-full bg-current opacity-60 mx-1" aria-hidden />}
      {label}
      <span className="sr-only">{met ? ', done' : ', not yet'}</span>
    </li>
  );
}
