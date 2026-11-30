'use client';

import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiRequest, type SaasUser, type SaasWorkspace } from '@/lib/saas-types';

export interface SignedInPayload {
  user: SaasUser;
  workspace: SaasWorkspace;
  accountDeletionCancelled?: boolean;
  newWorkspaceCreated?: boolean;
  recoveryCodeUsed?: boolean;
}

/** Second sign-in step: the code from the authenticator app (or a recovery code) after the password or Google. */
export function TwoFactorStep({
  challengeToken,
  onSignedIn,
  onCancel,
}: {
  challengeToken: string;
  onSignedIn: (data: SignedInPayload) => Promise<void> | void;
  onCancel: () => void;
}) {
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const res = await apiRequest<SignedInPayload>('/api/v1/auth/2fa/login', {
      method: 'POST',
      body: { challengeToken, code: code.trim() },
    });
    setBusy(false);
    if (!res.ok || !res.json.data) {
      if (res.json.errorCode === 'TWO_FACTOR_CHALLENGE_EXPIRED') {
        onCancel();
        return;
      }
      setError(typeof res.json.error === 'string' ? res.json.error : 'That code did not work. Try again.');
      return;
    }
    await onSignedIn(res.json.data);
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-1.5">
        <h2 className="font-display text-lg font-semibold">Enter your sign-in code</h2>
        <p className="text-xs text-muted-foreground">
          {useRecovery
            ? 'Enter one of the recovery codes you saved when you turned on two-step sign-in. Each works once.'
            : 'Open your authenticator app and enter the 6-digit code for Clip Network.'}
        </p>
      </div>
      {error && (
        <div role="alert" className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="two-factor-code">{useRecovery ? 'Recovery code' : 'Code'}</Label>
        <Input
          id="two-factor-code"
          autoFocus
          required
          autoComplete="one-time-code"
          inputMode={useRecovery ? 'text' : 'numeric'}
          maxLength={useRecovery ? 32 : 7}
          placeholder={useRecovery ? 'xxxxx-xxxxx' : '123456'}
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
      </div>
      <Button type="submit" className="w-full" disabled={busy}>
        {busy ? 'Checking…' : 'Continue'}
      </Button>
      <div className="flex items-center justify-between text-xs">
        <button type="button" className="text-primary hover:underline" onClick={() => { setUseRecovery((v) => !v); setCode(''); setError(null); }}>
          {useRecovery ? 'Use the authenticator code' : 'Use a recovery code'}
        </button>
        <button type="button" className="text-muted-foreground hover:text-foreground" onClick={onCancel}>
          Start over
        </button>
      </div>
    </form>
  );
}
