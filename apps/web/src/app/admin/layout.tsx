'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { Button } from '@/components/ui/button';
import { TwoFactorSettings } from '@/components/settings/TwoFactorSettings';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

interface TwoFactorGate {
  enabled: boolean;
  requiredForAdmin: boolean;
}

/**
 * Every admin page. In production a super admin must have two-step sign-in on (the API answers
 * ADMIN_2FA_REQUIRED otherwise), so instead of a page of failed requests this shows the setup right here.
 * The admin tools open after "Continue", so the recovery codes stay on screen until they are saved.
 */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const { token, user } = useAuth();
  const [gate, setGate] = useState<TwoFactorGate | null>(null);
  const [checking, setChecking] = useState(false);

  const check = useCallback(async () => {
    if (!token || user?.systemRole !== 'SUPER_ADMIN') return;
    setChecking(true);
    const res = await apiRequest<TwoFactorGate>('/api/v1/auth/2fa/status', { token });
    setChecking(false);
    // If the status cannot be read, let the pages load: the API still enforces the rule.
    setGate(res.ok && res.json.data ? res.json.data : { enabled: true, requiredForAdmin: false });
  }, [token, user?.systemRole]);

  useEffect(() => { void check(); }, [check]);

  // Not a super admin (each page's AppShell redirects), or not checked yet: nothing to gate.
  if (user?.systemRole !== 'SUPER_ADMIN') return <>{children}</>;
  if (!gate) return <AppShell title="Admin" requireSuperAdmin><p className="text-sm text-muted-foreground">Loading…</p></AppShell>;
  if (!gate.requiredForAdmin || gate.enabled) return <>{children}</>;

  return (
    <AppShell title="Admin" subtitle="Turn on two-step sign-in to use admin tools" requireSuperAdmin>
      <div className="max-w-2xl space-y-6">
        <div className="flex gap-3 rounded-xl border border-border bg-card p-5">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden />
          <div className="space-y-1.5 text-sm">
            <p className="font-medium text-foreground">Admin tools need two-step sign-in</p>
            <p className="text-muted-foreground">
              Admin tools can see every workspace, so a password alone is not enough. Set up an authenticator
              app below, save the recovery codes, then continue.
            </p>
          </div>
        </div>
        <TwoFactorSettings />
        <Button variant="outline" onClick={() => void check()} disabled={checking}>
          {checking ? 'Checking…' : 'Continue to admin tools'}
        </Button>
      </div>
    </AppShell>
  );
}
