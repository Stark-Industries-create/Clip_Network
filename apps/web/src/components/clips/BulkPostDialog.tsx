'use client';

import { useEffect, useState } from 'react';
import { Loader2, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog } from '@/components/ui/dialog';
import { PlatformIcon, ProfilePhoto } from '@/components/ui/profile-photo';
import { useAuth } from '@/components/providers/AuthProvider';
import { humanize } from '@/lib/humanize';
import { apiRequest, type SocialAccount } from '@/lib/saas-types';
import { futureDefault, rememberAccounts, rememberedAccounts, rememberFuture, startingAccounts } from '@/lib/post-memory';
import { onePerPlatform, type RepeatPost } from '@/lib/repeat-posts';
import { cn } from '@/lib/utils';
import { AWAITING } from './post-label';
import { RepeatNotice } from './RepeatNotice';

export type BulkPostClip = { id: string; title: string; approvalStatus: string; creatorId?: string | null };

type Posted = { created: number; skipped: number; waitingForApproval: boolean };

/**
 * Posts many clips at once (the Clips library's "Post selected"): one choice of accounts for all of them, each clip
 * gets its own title and hashtags from the server, and clips waiting for review are approved on the way (reviewers
 * only). The accounts start as the ones last used for these creators, and the choice is remembered for next time.
 * Clips go one after another, so a failure stops nothing else; the end says how many went and why any did not.
 */
export function BulkPostDialog({ clips, open, onClose, onDone }: {
  clips: BulkPostClip[];
  open: boolean;
  onClose: () => void;
  onDone?: () => void | Promise<void>;
}) {
  const { token, notify, permissions } = useAuth();
  const canReview = permissions.includes('clip.review');
  const [accounts, setAccounts] = useState<SocialAccount[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [future, setFuture] = useState(futureDefault);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [error, setError] = useState('');
  const creators = [...new Set(clips.map((clip) => clip.creatorId).filter((id): id is string => Boolean(id)))];
  const creatorsKey = creators.join(',');
  const [repeats, setRepeats] = useState<Record<string, RepeatPost[]>>({});
  const clipsKey = clips.map((clip) => clip.id).join(',');

  useEffect(() => {
    if (!open || !token) return;
    let live = true;
    setAccounts(null);
    setLoadFailed(false);
    setError('');
    setDone(0);
    void apiRequest<SocialAccount[]>('/api/v1/social-accounts', { token }).then((res) => {
      if (!live) return;
      if (!res.ok) { setLoadFailed(true); return; }
      const list = res.json.data ?? [];
      setAccounts(list);
      const usable = list.filter((a) => (a.status ?? 'CONNECTED') === 'CONNECTED');
      const remembered = creatorsKey ? creatorsKey.split(',').flatMap((id) => rememberedAccounts(id) ?? []) : [];
      setPicked(new Set(startingAccounts(usable, remembered.length ? remembered : null)));
    }).catch(() => { if (live) setLoadFailed(true); });
    return () => { live = false; };
  }, [open, token, creatorsKey]);

  // Which of these clips are on some account already, for the warning about repeats only.
  useEffect(() => {
    if (!open || !token || !clipsKey) return;
    let live = true;
    setRepeats({});
    const ids = clipsKey.split(',');
    for (let at = 0; at < ids.length; at += 50) {
      void apiRequest<Record<string, RepeatPost[]>>(`/api/v1/clips/repeats?ids=${ids.slice(at, at + 50).join(',')}`, { token })
        .then((res) => { if (live && res.ok) setRepeats((now) => ({ ...now, ...res.json.data })); }).catch(() => undefined);
    }
    return () => { live = false; };
  }, [open, token, clipsKey]);

  const pickedAccounts = (accounts ?? []).filter((a) => picked.has(a.id));
  const pickedIds = pickedAccounts.map((a) => a.id);

  function toggle(id: string) {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function submit() {
    if (!token || busy || !pickedIds.length) return;
    setBusy(true);
    setError('');
    let posted = 0;
    let waiting = 0;
    const failed: string[] = [];
    for (const [index, clip] of clips.entries()) {
      setDone(index);
      const res = await apiRequest<Posted>(`/api/v1/clips/${clip.id}/posts`, {
        method: 'POST', token, body: { socialAccountIds: pickedIds, alsoRouteFuture: future },
      });
      if (!res.ok || !res.json.data) {
        failed.push(typeof res.json.error === 'string' ? res.json.error : 'Could not post it.');
        continue;
      }
      if (res.json.data.waitingForApproval) {
        const approved = AWAITING.includes(clip.approvalStatus) && canReview
          && (await apiRequest(`/api/v1/clips/${clip.id}/decision`, { method: 'POST', token, body: { decision: 'APPROVED' } })).ok;
        if (!approved) { waiting += 1; continue; }
      }
      posted += 1;
    }
    setDone(clips.length);
    for (const creatorId of creators) rememberAccounts(creatorId, pickedIds);
    rememberFuture(future);
    setBusy(false);
    const parts = [`${posted} of ${clips.length} ${clips.length === 1 ? 'clip is' : 'clips are'} posting.`];
    if (waiting) parts.push(`${waiting} wait for approval.`);
    if (failed.length) parts.push(`${failed.length} could not be posted: ${failed[0]}`);
    if (failed.length === clips.length) { setError(parts.join(' ')); return; }
    notify(parts.join(' '), failed.length ? 'error' : 'success', { label: 'See it in the calendar', href: '/calendar' });
    onClose();
    await onDone?.();
  }

  const count = clips.length;
  return (
    <Dialog open={open} onClose={() => { if (!busy) onClose(); }} title={`Post ${count} ${count === 1 ? 'clip' : 'clips'}`}
      description="Unreviewed clips are approved as they post."
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => void submit()} disabled={busy || !pickedIds.length || !accounts}>
            {busy ? <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Send aria-hidden className="h-4 w-4" />}
            {busy ? `Posting ${Math.min(done + 1, count)} of ${count}` : `Post ${count} to ${pickedIds.length} ${pickedIds.length === 1 ? 'account' : 'accounts'}`}
          </Button>
        </>
      )}>
      {loadFailed && <p role="alert" className="text-sm text-destructive">Could not load your accounts. Nothing was posted.</p>}
      {!accounts && !loadFailed && <p className="text-sm text-muted-foreground">Loading your accounts…</p>}
      {accounts && accounts.length === 0 && (
        <p className="text-sm text-muted-foreground">Connect an account to post.</p>
      )}
      {accounts && accounts.length > 0 && (
        <div className="space-y-4">
          <ul className="space-y-2" aria-label="Accounts">
            {accounts.map((account) => {
              const signedOut = (account.status ?? 'CONNECTED') !== 'CONNECTED';
              const disabled = signedOut || busy;
              return (
                <li key={account.id}>
                  <label className={cn(
                    'flex items-center gap-3 rounded-lg border border-border px-3 py-2 transition-colors duration-150 ease-out motion-reduce:transition-none pointer-coarse:min-h-11',
                    disabled ? 'opacity-60' : 'cursor-pointer hover:bg-secondary/60',
                    picked.has(account.id) && !disabled && 'border-primary/50 bg-primary/5',
                  )}>
                    <Checkbox checked={picked.has(account.id)} disabled={disabled} onChange={() => toggle(account.id)}
                      aria-label={`Post to ${account.accountHandle}`} />
                    <ProfilePhoto src={account.avatarUrl} name={account.accountName} size={28} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{account.accountName}</span>
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        <PlatformIcon platform={account.platform} className="h-3 w-3" />
                        <span className="truncate">{humanize(account.platform)} · {account.accountHandle}</span>
                      </span>
                    </span>
                    {signedOut && <span className="shrink-0 text-xs text-destructive">Sign in again</span>}
                  </label>
                </li>
              );
            })}
          </ul>
          <label className="flex cursor-pointer items-start gap-2.5 text-sm">
            <Checkbox checked={future} onChange={(e) => setFuture(e.target.checked)} disabled={busy} className="mt-0.5" />
            <span>
              Send {creators.length > 1 ? 'these creators\u2019' : 'this creator\u2019s'} future clips here too
              <span className="block text-xs text-muted-foreground">They still wait for approval unless Autopilot is on.</span>
            </span>
          </label>
          <RepeatNotice picked={pickedAccounts} repeatsByClip={clips.map((clip) => repeats[clip.id] ?? [])} disabled={busy}
            onKeepOne={() => setPicked(new Set(onePerPlatform(pickedAccounts).map((a) => a.id)))} />
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
      )}
    </Dialog>
  );
}
