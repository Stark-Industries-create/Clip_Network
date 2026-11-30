'use client';

import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsTabs } from '@/components/layout/SettingsTabs';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { AccountDeletion } from '@/components/settings/DangerZone';

export default function ProfileSettingsPage() {
  const { token, user, refreshSession, notify } = useAuth();
  const [name, setName] = useState(user?.name ?? '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [busy, setBusy] = useState<'profile' | 'password' | null>(null);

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

        <AccountDeletion />
      </div>
    </AppShell>
  );
}
