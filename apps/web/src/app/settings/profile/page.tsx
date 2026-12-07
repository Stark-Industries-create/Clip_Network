'use client';

import React, { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsTabs } from '@/components/layout/SettingsTabs';
import { useAuth } from '@/components/providers/AuthProvider';
import { API_BASE, apiRequest } from '@/lib/saas-types';
import { AccountDeletion } from '@/components/settings/DangerZone';
import { TwoFactorSettings } from '@/components/settings/TwoFactorSettings';
import { workspaceHeader } from '@/lib/active-workspace';

export default function ProfileSettingsPage() {
  const { token, user, refreshSession, notify } = useAuth();
  const [name, setName] = useState(user?.name ?? '');
  // The user arrives after sign-in finishes loading, so fill the name in once it does.
  const userName = user?.name;
  useEffect(() => {
    if (userName) setName(userName);
  }, [userName]);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [busy, setBusy] = useState<'profile' | 'password' | 'export' | null>(null);

  // A file download, which apiRequest (JSON only) cannot do: the same sign-in, sent as the bearer token
  // when there is one and as the session cookie otherwise.
  async function downloadData() {
    if (busy) return;
    setBusy('export');
    try {
      const res = await fetch(`${API_BASE}/api/v1/account/export`, {
        // The browser session is the httpOnly cookie; `token` is only a signed-in marker now.
        credentials: 'include',
        headers: workspaceHeader(),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: unknown };
        notify(typeof json.error === 'string' ? json.error : 'Could not prepare your data. Try again.', 'error');
        return;
      }
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = `clip-network-data-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
      notify('Your data is downloading.', 'success');
    } catch {
      notify('Could not reach Clip Network. Check your connection and retry.', 'error');
    } finally {
      setBusy(null);
    }
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!token || busy) return;
    setBusy('profile');
    const res = await apiRequest('/api/v1/account/profile', {
      method: 'PATCH',
      token,
      body: { name },
    });
    if (res.ok) {
      await refreshSession();
      notify('Profile updated.', 'success');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not save your profile. Try again.', 'error');
    }
    setBusy(null);
  }

  async function updatePassword(e: React.FormEvent) {
    e.preventDefault();
    if (!token || busy) return;
    setBusy('password');
    const res = await apiRequest('/api/v1/auth/change-password', {
      method: 'POST',
      token,
      body: { currentPassword, newPassword },
    });
    if (res.ok) {
      setCurrentPassword('');
      setNewPassword('');
      notify('Password updated.', 'success');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not change your password. Try again.', 'error');
    }
    setBusy(null);
  }

  return (
    <AppShell
      title="Profile"
      subtitle="Your name, password and sign-in security."
      breadcrumb="SETTINGS / PROFILE"
    >
      <SettingsTabs />
      <div className="grid gap-6 lg:grid-cols-2 max-w-4xl">
        <form onSubmit={saveProfile} className="space-y-4 rounded-xl border border-border bg-card/60 p-5">
          <h2 className="font-display text-sm font-semibold">Your details</h2>
          <div className="space-y-1">
            <Label htmlFor="profile-name">Full name</Label>
            <Input id="profile-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="profile-email">Email</Label>
            <Input id="profile-email" disabled value={user?.email ?? ''} />
          </div>
          <Button type="submit" size="sm" disabled={busy !== null}>
            {busy === 'profile' ? 'Saving…' : 'Save changes'}
          </Button>
        </form>

        <form onSubmit={updatePassword} className="space-y-4 rounded-xl border border-border bg-card/60 p-5">
          <h2 className="font-display text-sm font-semibold">Change password</h2>
          <div className="space-y-1">
            <Label htmlFor="current-password">Current password</Label>
            <Input id="current-password" type="password" autoComplete="current-password" required value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="new-password">New password (8+ characters, a letter and a number)</Label>
            <Input id="new-password" type="password" autoComplete="new-password" required minLength={8} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
          </div>
          <Button type="submit" variant="outline" size="sm" disabled={busy !== null}>
            {busy === 'password' ? 'Updating…' : 'Update password'}
          </Button>
        </form>

        <TwoFactorSettings />

        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/60 p-5 lg:col-span-2" aria-labelledby="your-data-heading">
          <div className="min-w-0 max-w-xl space-y-1">
            <h2 id="your-data-heading" className="font-display text-sm font-semibold">Your data</h2>
            <p className="text-xs text-muted-foreground">
              A copy of your profile and, for workspaces you own or manage, their settings, creators, campaigns,
              clip details, posts and invoices. Videos are not included; download them from each clip.
            </p>
          </div>
          <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => void downloadData()}>
            {busy === 'export' ? 'Preparing…' : 'Download my data'}
          </Button>
        </section>

        {/* Rare and destructive: closed until someone opens it. */}
        <details className="group lg:col-span-2">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-md py-1 text-xs text-muted-foreground transition-colors duration-150 ease-out motion-reduce:transition-none hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
            <ChevronRight aria-hidden className="h-3.5 w-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none group-open:rotate-90" />
            Delete my account
          </summary>
          <div className="mt-3">
            <AccountDeletion />
          </div>
        </details>
      </div>
    </AppShell>
  );
}
