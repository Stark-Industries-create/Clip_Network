'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

interface TwoFactorStatus {
  enabled: boolean;
  pending: boolean;
  recoveryCodesLeft: number;
  requiredForAdmin: boolean;
}

/** Settings > Profile: turn two-step sign-in (an authenticator app code at sign-in) on or off. */
export function TwoFactorSettings() {
  const { token, notify } = useAuth();
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<TwoFactorStatus>('/api/v1/auth/2fa/status', { token });
    if (res.ok && res.json.data) setStatus(res.json.data);
  }, [token]);

  useEffect(() => { void load(); }, [load]);

  const failed = (res: { json: { error?: unknown } }, fallback: string) =>
    notify(typeof res.json.error === 'string' ? res.json.error : fallback, 'error');

  async function start() {
    if (busy) return;
    setBusy(true);
    const res = await apiRequest<{ secret: string; otpauthUrl: string }>('/api/v1/auth/2fa/setup', { method: 'POST', token });
    setBusy(false);
    if (!res.ok || !res.json.data) return failed(res, 'Could not start setup. Try again.');
    setCode('');
    setSetup(res.json.data);
  }

  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const res = await apiRequest<{ recoveryCodes: string[] }>('/api/v1/auth/2fa/confirm', { method: 'POST', token, body: { code: code.trim() } });
    setBusy(false);
    if (!res.ok || !res.json.data) return failed(res, 'That code did not work. Try again.');
    setSetup(null);
    setCode('');
    setRecoveryCodes(res.json.data.recoveryCodes);
    notify('Two-step sign-in is on. Other devices were signed out.', 'success');
    await load();
  }

  async function disable(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const res = await apiRequest('/api/v1/auth/2fa/disable', { method: 'POST', token, body: { code: code.trim() } });
    setBusy(false);
    if (!res.ok) return failed(res, 'That code did not work. Try again.');
    setCode('');
    setRecoveryCodes(null);
    notify('Two-step sign-in is off.', 'info');
    await load();
  }

  if (!status) return null;
  return (
    <section className="rounded-lg border border-border bg-card p-6 space-y-4 lg:col-span-2" aria-labelledby="two-step-heading">
      <div className="space-y-1">
        <h2 id="two-step-heading" className="font-display text-sm font-semibold">Two-step sign-in</h2>
        <p className="text-sm text-muted-foreground">
          {status.enabled
            ? `On. Signing in asks for a code from your authenticator app. Recovery codes left: ${status.recoveryCodesLeft}.`
            : 'Off. Turn it on to ask for a code from an authenticator app (Google Authenticator, 1Password, Authy) each time you sign in.'}
        </p>
        {status.requiredForAdmin && !status.enabled && (
          <p className="text-sm text-destructive">Admin tools stay locked until two-step sign-in is on.</p>
        )}
      </div>

      {recoveryCodes && (
        <div className="space-y-2 rounded-md border border-border p-4">
          <p className="text-sm font-medium">Save these recovery codes now. Each one signs you in once if you lose your phone. They are not shown again.</p>
          <ul className="grid grid-cols-2 gap-1 font-mono text-sm sm:grid-cols-5">
            {recoveryCodes.map((c) => <li key={c}>{c}</li>)}
          </ul>
          <Button type="button" variant="outline" size="sm" onClick={() => setRecoveryCodes(null)}>I saved them</Button>
        </div>
      )}

      {!status.enabled && !setup && (
        <Button type="button" size="sm" disabled={busy} onClick={() => void start()}>
          {busy ? 'Starting…' : 'Set up two-step sign-in'}
        </Button>
      )}

      {!status.enabled && setup && (
        <form onSubmit={confirm} className="space-y-3 max-w-xl">
          <p className="text-sm text-muted-foreground">
            In your authenticator app, add an account with this key (or open the setup link on this device), then enter the 6-digit code it shows.
          </p>
          <div className="space-y-1">
            <Label htmlFor="totp-secret">Setup key</Label>
            <Input id="totp-secret" readOnly value={setup.secret} className="font-mono" onFocus={(e) => e.currentTarget.select()} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="totp-url">Setup link</Label>
            <Input id="totp-url" readOnly value={setup.otpauthUrl} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="totp-confirm-code">Code from the app</Label>
            <Input id="totp-confirm-code" required inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} />
          </div>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy}>{busy ? 'Checking…' : 'Turn on'}</Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setSetup(null)}>Cancel</Button>
          </div>
        </form>
      )}

      {status.enabled && (
        <form onSubmit={disable} className="space-y-3 max-w-sm">
          <div className="space-y-1">
            <Label htmlFor="totp-disable-code">Code from the app, or a recovery code</Label>
            <Input id="totp-disable-code" required autoComplete="one-time-code" maxLength={32} value={code} onChange={(e) => setCode(e.target.value)} />
          </div>
          <Button type="submit" variant="outline" size="sm" disabled={busy}>{busy ? 'Turning off…' : 'Turn off two-step sign-in'}</Button>
        </form>
      )}
    </section>
  );
}
