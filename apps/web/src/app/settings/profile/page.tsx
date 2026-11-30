'use client';

import React, { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsTabs } from '@/components/layout/SettingsTabs';
import { useAuth } from '@/components/providers/AuthProvider';
import { API_BASE, apiRequest } from '@/lib/saas-types';
import { AccountDeletion } from '@/components/settings/DangerZone';
import { TwoFactorSettings } from '@/components/settings/TwoFactorSettings';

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
      notify(typeof res.json.error === 'string' ? res.json.error : 'Password update failed.', 'error');
    }
    setBusy(null);
  }

  return (
    <AppShell
      title="Profile"
      subtitle="Update your name and password."
      breadcrumb="SETTINGS / PROFILE"
    >
      <SettingsTabs />
      <div className="grid gap-6 lg:grid-cols-2 max-w-4xl">
        <form onSubmit={saveProfile} className="rounded-lg border border-border bg-card p-6 space-y-4">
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

        <form onSubmit={updatePassword} className="rounded-lg border border-border bg-card p-6 space-y-4">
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

        <section className="rounded-lg border border-border bg-card p-6 space-y-3">
          <h2 className="font-display text-sm font-semibold">Your data</h2>
          <p className="text-sm text-muted-foreground">
            Download a copy of your profile and, for workspaces you own or manage, their settings, creators, campaigns,
            clip details, posts and invoices. Videos are not included; download them from each clip.
          </p>
          <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => void downloadData()}>
            {busy === 'export' ? 'Preparing…' : 'Download my data'}
          </Button>
        </section>

        <TwoFactorSettings />

        <AccountDeletion />
      </div>
    </AppShell>
  );
}
