'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Lock, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { TwoFactorSettings } from '@/components/settings/TwoFactorSettings';
import { useAuth } from '@/components/providers/AuthProvider';
import { AdminScreen, AdminShell } from '@/components/admin/console/AdminShell';
import { AdminPage } from '@/components/admin/console/kit';
import { apiRequest } from '@/lib/saas-types';

interface TwoFactorGate {
  enabled: boolean;
  requiredForAdmin: boolean;
}

/**
 * Every admin page sits in the admin console frame. Before it opens:
 * - signed out: back to sign-in;
 * - not a company admin: a plain permission screen (no admin data is requested);
 * - in production a company admin must have two-step sign-in on (the API answers ADMIN_2FA_REQUIRED otherwise),
 *   so the setup shows here instead of a page of failed requests. The tools open after "Continue", so the
 *   recovery codes stay on screen until they are saved.
 */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { booting, token, user } = useAuth();
  const [gate, setGate] = useState<TwoFactorGate | null>(null);
  const [checking, setChecking] = useState(false);
  const isAdmin = user?.systemRole === 'SUPER_ADMIN';

  const check = useCallback(async () => {
    if (!token || !isAdmin) return;
    setChecking(true);
    const res = await apiRequest<TwoFactorGate>('/api/v1/auth/2fa/status', { token });
    setChecking(false);
    // If the status cannot be read, let the pages load: the API still enforces the rule.
    setGate(res.ok && res.json.data ? res.json.data : { enabled: true, requiredForAdmin: false });
  }, [token, isAdmin]);

  useEffect(() => { void check(); }, [check]);
  useEffect(() => { if (!booting && !user) router.replace('/login'); }, [booting, user, router]);
  useEffect(() => {
    document.documentElement.classList.add('app-calm');
    return () => document.documentElement.classList.remove('app-calm');
  }, []);

  if (booting || !user) {
    return (
      <AdminScreen>
        <div role="status" aria-busy="true" className="space-y-3">
          <span className="sr-only">Opening admin console…</span>
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-24 w-full" />
        </div>
      </AdminScreen>
    );
  }

  if (!isAdmin) {
    return (
      <AdminScreen>
        <EmptyState
          icon={Lock}
          title="This area is for Clip Network staff"
          description="Your account cannot open admin tools. If you should have access, ask another company admin to give it to you."
          action={{ label: 'Back to your workspace', href: '/dashboard' }}
        />
      </AdminScreen>
    );
  }

  if (!gate) {
    return (
      <AdminShell userName={user.name}>
        <AdminPage title="Admin console">
          <div role="status" aria-busy="true" className="space-y-3">
            <span className="sr-only">Checking your sign-in…</span>
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-64 w-full" />
          </div>
        </AdminPage>
      </AdminShell>
    );
  }

  if (gate.requiredForAdmin && !gate.enabled) {
    return (
      <AdminShell userName={user.name}>
        <AdminPage title="Turn on two-step sign-in" description="Admin tools can see every workspace, so a password alone is not enough.">
          <div className="max-w-2xl space-y-6">
            <div className="flex gap-3 rounded-md border border-border bg-card p-4">
              <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
              <p className="text-sm text-muted-foreground">Set up an authenticator app below, save the recovery codes, then continue.</p>
            </div>
            <TwoFactorSettings />
            <Button variant="outline" onClick={() => void check()} disabled={checking}>
              {checking ? 'Checking…' : 'Continue to admin tools'}
            </Button>
          </div>
        </AdminPage>
      </AdminShell>
    );
  }

  return <AdminShell userName={user.name}>{children}</AdminShell>;
}
