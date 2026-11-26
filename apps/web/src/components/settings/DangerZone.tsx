'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

const longDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

/** Workspace settings: delete the workspace after a grace period, or cancel while it is waiting. Owners only. */
export function WorkspaceDeletion() {
  const { token, workspace, workspaceRole, refreshSession, notify } = useAuth();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  if (!workspace) return null;
  const scheduled = workspace.deletionScheduledAt ?? null;
  const owner = workspaceRole === 'OWNER';

  async function request(method: 'POST' | 'DELETE') {
    if (!token || busy) return;
    setBusy(true);
    const res = await apiRequest<{ deletionScheduledAt: string | null }>('/api/v1/workspace/deletion', {
      method, token, ...(method === 'POST' ? { body: { confirmName: typed } } : {}),
    });
    setBusy(false);
    if (!res.ok) {
      notify(typeof res.json.error === 'string' ? res.json.error : 'That did not work. Try again.', 'error');
      return;
    }
    setOpen(false);
    setTyped('');
    await refreshSession();
    notify(method === 'POST' ? 'Workspace deletion scheduled. Automation is paused.' : 'Deletion cancelled. Automation is back on.', 'success');
  }

  return (
    <section className="max-w-lg rounded-lg border border-destructive/40 bg-card p-6 space-y-3" aria-labelledby="delete-workspace">
      <h2 id="delete-workspace" className="flex items-center gap-2 text-sm font-semibold text-destructive">
        <AlertTriangle className="h-4 w-4" aria-hidden="true" /> Delete workspace
      </h2>
      {scheduled ? (
        <>
          <p className="text-sm">
            This workspace will be deleted on <strong>{longDate(scheduled)}</strong>. Until then nothing new is made or posted, and an
            owner can cancel.
          </p>
          {owner && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void request('DELETE')}>
              {busy ? 'Cancelling…' : 'Cancel deletion'}
            </Button>
          )}
        </>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            Deletes every clip, recording, creator, campaign and setting in this workspace, the videos we stored, and our access to
            its connected social accounts. A paid plan is cancelled. You have 14 days to change your mind; automation stops right away.
            Clips already posted stay on the platforms.
          </p>
          <p className="text-xs text-muted-foreground">
            Leaving Clip Network altogether? Delete your account under Profile instead: it takes the workspaces only you use with it.
          </p>
          {!owner ? (
            <p className="text-xs text-muted-foreground">Only an owner can delete the workspace.</p>
          ) : !open ? (
            <Button size="sm" variant="outline" className="border-destructive/50 text-destructive" onClick={() => setOpen(true)}>
              Delete this workspace…
            </Button>
          ) : (
            <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void request('POST'); }}>
              <Label htmlFor="confirm-workspace-name">Type <strong>{workspace.name}</strong> to confirm</Label>
              <Input id="confirm-workspace-name" value={typed} autoComplete="off" onChange={(event) => setTyped(event.target.value)} />
              <div className="flex gap-2">
                <Button type="submit" size="sm" variant="destructive" disabled={busy || typed.trim() !== workspace.name.trim()}>
                  {busy ? 'Scheduling…' : 'Delete in 14 days'}
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => { setOpen(false); setTyped(''); }}>Keep it</Button>
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
}

type AccountPreview = { graceDays: number; deletedWith: string[]; blocking: string[]; leaving: string[] };

/** Profile settings: delete the signed-in account. Signing in again within the grace period cancels it. */
export function AccountDeletion() {
  const { token, user, notify } = useAuth();
  const router = useRouter();
  const [preview, setPreview] = useState<AccountPreview | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token || !open) return;
    setPreviewFailed(false);
    void apiRequest<AccountPreview>('/api/v1/account/deletion', { token })
      .then((res) => { if (res.ok && res.json.data) setPreview(res.json.data); else setPreviewFailed(true); });
  }, [token, open, attempt]);

  async function confirm(event: React.FormEvent) {
    event.preventDefault();
    if (!token || busy) return;
    setBusy(true);
    const res = await apiRequest('/api/v1/account/deletion', { method: 'POST', token, body: { confirmEmail: typed } });
    setBusy(false);
    if (!res.ok) {
      notify(typeof res.json.error === 'string' ? res.json.error : 'That did not work. Try again.', 'error');
      return;
    }
    // Every session ended on the server, this one included.
    try { localStorage.removeItem('clip_network_session_token'); } catch { /* storage unavailable */ }
    notify('Your account will be deleted in 14 days. Sign in before then to keep it.', 'info');
    router.replace('/login');
    window.setTimeout(() => window.location.reload(), 300);
  }

  if (!user) return null;
  return (
    <section className="rounded-lg border border-destructive/40 bg-card p-6 space-y-3 lg:col-span-2" aria-labelledby="delete-account">
      <h2 id="delete-account" className="flex items-center gap-2 text-sm font-semibold text-destructive">
        <AlertTriangle className="h-4 w-4" aria-hidden="true" /> Delete account
      </h2>
      <p className="text-xs text-muted-foreground">
        Signs you out everywhere and turns off your developer keys now; your account is deleted for good after 14 days. Signing in
        again before then cancels it.
      </p>
      {!open ? (
        <Button size="sm" variant="outline" className="border-destructive/50 text-destructive" onClick={() => setOpen(true)}>
          Delete my account…
        </Button>
      ) : (
        <div className="space-y-3">
          {previewFailed && (
            <div role="alert" className="flex items-center gap-3 text-xs">
              <span>Could not check your workspaces.</span>
              <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>Retry</Button>
            </div>
          )}
          {!preview && !previewFailed && <p role="status" className="text-xs text-muted-foreground">Checking your workspaces…</p>}
          {preview && (
            <ul className="space-y-1 text-xs">
              {preview.deletedWith.length > 0 && <li>Deleted with your account (nobody else uses them): <strong>{preview.deletedWith.join(', ')}</strong></li>}
              {preview.leaving.length > 0 && <li>You leave: {preview.leaving.join(', ')}</li>}
              {preview.blocking.length > 0 && (
                <li className="text-destructive">
                  Other people use <strong>{preview.blocking.join(', ')}</strong> and nobody else owns {preview.blocking.length === 1 ? 'it' : 'them'}.
                  Make someone else an owner under Team, or delete the workspace first.
                </li>
              )}
            </ul>
          )}
          {preview && preview.blocking.length === 0 && (
            <form className="space-y-2" onSubmit={confirm}>
              <Label htmlFor="confirm-account-email">Type <strong>{user.email}</strong> to confirm</Label>
              <Input id="confirm-account-email" value={typed} autoComplete="off" onChange={(event) => setTyped(event.target.value)} />
              <div className="flex gap-2">
                <Button type="submit" size="sm" variant="destructive" disabled={busy || typed.trim().toLowerCase() !== user.email.toLowerCase()}>
                  {busy ? 'Deleting…' : 'Delete my account'}
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => { setOpen(false); setTyped(''); }}>Keep it</Button>
              </div>
            </form>
          )}
        </div>
      )}
    </section>
  );
}
