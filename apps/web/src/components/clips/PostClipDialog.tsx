'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { CalendarClock, Loader2, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog } from '@/components/ui/dialog';
import { Input, Textarea } from '@/components/ui/input';
import { PlatformIcon, ProfilePhoto } from '@/components/ui/profile-photo';
import { useAuth } from '@/components/providers/AuthProvider';
import { fromLocalInput, timeZoneName } from '@/components/publishing/PostEditor';
import { humanize } from '@/lib/humanize';
import { apiRequest, type SocialAccount } from '@/lib/saas-types';
import { cn } from '@/lib/utils';
import { AWAITING, postButtonLabel } from './post-label';

export type PostableClip = { id: string; title: string; approvalStatus: string; executionStatus: string };

type Posted = { created: number; skipped: number; published: number; routed: number; waitingForApproval: boolean; scheduledFor: string | null };

const accountsWord = (n: number) => `${n} ${n === 1 ? 'account' : 'accounts'}`;

/**
 * Post one clip to the accounts a person ticks: caption, now or a set time, and optionally every future
 * clip of the creator too. No posting rule is needed first. Accounts the clip already posts to stay
 * ticked and locked; accounts that need a new sign-in cannot be picked.
 */
export function PostClipDialog({ clip, open, onClose, onDone }: {
  clip: PostableClip;
  open: boolean;
  onClose: () => void;
  onDone?: () => Promise<void> | void;
}) {
  const { token, notify, permissions } = useAuth();
  const canReview = permissions.includes('clip.review');
  const [accounts, setAccounts] = useState<SocialAccount[] | null>(null);
  const [already, setAlready] = useState<Set<string>>(new Set());
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [caption, setCaption] = useState('');
  const [later, setLater] = useState(false);
  const [when, setWhen] = useState('');
  const [future, setFuture] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || !token) return;
    let live = true;
    setAccounts(null);
    setError('');
    setCaption('');
    void Promise.all([
      apiRequest<SocialAccount[]>('/api/v1/social-accounts', { token }),
      apiRequest<{ publishPosts?: { socialAccountId: string }[] }>(`/api/v1/clips/${clip.id}`, { token }),
    ]).then(([list, detail]) => {
      if (!live) return;
      const connected = list.ok ? list.json.data ?? [] : [];
      const posting = new Set((detail.json.data?.publishPosts ?? []).map((post) => post.socialAccountId));
      setAccounts(connected);
      setAlready(posting);
      // Start with every account that can take it, except ones already set: most people post everywhere.
      setPicked(new Set(connected.filter((a) => (a.status ?? 'CONNECTED') === 'CONNECTED' && !posting.has(a.id)).map((a) => a.id)));
    });
    return () => { live = false; };
  }, [open, token, clip.id, clip.title]);

  const scheduledFor = later ? fromLocalInput(when) : null;
  const label = postButtonLabel(clip, later, canReview);

  function toggle(id: string) {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function rememberReturn() {
    try { window.sessionStorage.setItem('clipnetwork.afterConnect', `/clips/${clip.id}#where-it-posts`); } catch { /* optional */ }
  }

  async function submit() {
    if (!token || busy || picked.size === 0) return;
    if (later && !scheduledFor) { setError('Pick a date and time, or choose to post it without one.'); return; }
    setBusy(true);
    setError('');
    const res = await apiRequest<Posted>(`/api/v1/clips/${clip.id}/posts`, {
      method: 'POST', token,
      body: { socialAccountIds: [...picked], captionText: caption.trim() || undefined, scheduledFor, alsoRouteFuture: future },
    });
    if (!res.ok || !res.json.data) {
      setBusy(false);
      setError(typeof res.json.error === 'string' ? res.json.error : 'Could not post this clip. Try again.');
      return;
    }
    const result = res.json.data;
    const at = scheduledFor ? new Date(scheduledFor).toLocaleString() : '';
    let message: string;
    if (!result.waitingForApproval) {
      message = at ? `Scheduled for ${at}.` : `Posting to ${accountsWord(picked.size)}.`;
    } else if (AWAITING.includes(clip.approvalStatus) && canReview) {
      const decided = await apiRequest(`/api/v1/clips/${clip.id}/decision`, {
        method: 'POST', token, body: { decision: 'APPROVED', ...(scheduledFor ? { scheduledFor } : {}) },
      });
      message = !decided.ok
        ? 'Posts are ready. They go out once the clip is approved.'
        : at ? `Approved and scheduled for ${at}.` : `Approved. Posting to ${accountsWord(picked.size)}.`;
    } else {
      message = 'Posts are ready. They go out once the clip is approved.';
    }
    if (result.routed) message += " This creator's next clips will go there too.";
    setBusy(false);
    notify(message, 'success');
    onClose();
    await onDone?.();
  }

  const none = accounts !== null && accounts.length === 0;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Post to accounts"
      description={<span className="line-clamp-2">{clip.title}</span>}
      className="max-w-lg"
      footer={none ? (
        <>
          <Button variant="ghost" onClick={onClose}>Close</Button>
          <Button asChild><Link href="/social-accounts" onClick={rememberReturn}>Connect an account</Link></Button>
        </>
      ) : (
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => void submit()} disabled={busy || accounts === null || picked.size === 0}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : later ? <CalendarClock className="h-4 w-4" /> : <Send className="h-4 w-4" />}
            {label}
          </Button>
        </>
      )}
    >
      {accounts === null ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading accounts">
          {[0, 1].map((i) => <div key={i} className="h-12 animate-pulse rounded-lg bg-secondary/60" />)}
        </div>
      ) : none ? (
        <p className="text-sm text-muted-foreground">
          Connect YouTube, TikTok, Instagram, Facebook or X once, and every clip can go out from here in one click.
        </p>
      ) : (
        <div className="space-y-4">
          <fieldset className="min-w-0">
            <legend className="mb-2 text-xs font-medium text-muted-foreground">Where it goes</legend>
            <ul className="max-h-56 space-y-1.5 overflow-y-auto">
              {accounts.map((account) => {
                const set = already.has(account.id);
                const signedOut = (account.status ?? 'CONNECTED') !== 'CONNECTED';
                const disabled = set || signedOut || busy;
                return (
                  <li key={account.id}>
                    <label className={cn(
                      'flex items-center gap-3 rounded-lg border border-border px-3 py-2 transition-colors duration-150 ease-out motion-reduce:transition-none',
                      disabled ? 'opacity-60' : 'cursor-pointer hover:bg-secondary/60',
                      picked.has(account.id) && !disabled && 'border-primary/50 bg-primary/5',
                    )}>
                      <Checkbox checked={set || picked.has(account.id)} disabled={disabled} onChange={() => toggle(account.id)}
                        aria-label={`Post to ${account.accountHandle}`} />
                      <ProfilePhoto src={account.avatarUrl} name={account.accountName} size={28} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{account.accountName}</span>
                        <span className="flex items-center gap-1 text-xs text-muted-foreground">
                          <PlatformIcon platform={account.platform} className="h-3 w-3" />
                          <span className="truncate">{humanize(account.platform)} · {account.accountHandle}</span>
                        </span>
                      </span>
                      {set && <span className="shrink-0 text-xs text-muted-foreground">Already set</span>}
                      {signedOut && !set && <span className="shrink-0 text-xs text-destructive">Sign in again</span>}
                    </label>
                  </li>
                );
              })}
            </ul>
            <Link href="/social-accounts" onClick={rememberReturn} className="mt-2 inline-block text-xs font-medium text-primary hover:underline">
              + Connect another account
            </Link>
          </fieldset>

          <div>
            <label htmlFor={`caption-${clip.id}`} className="mb-1.5 block text-xs font-medium text-muted-foreground">Caption (optional)</label>
            <Textarea id={`caption-${clip.id}`} value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={5000} rows={3} disabled={busy}
              placeholder={clip.title} aria-describedby={`caption-help-${clip.id}`} />
            <p id={`caption-help-${clip.id}`} className="mt-1 text-xs text-muted-foreground">
              {caption.trim() ? 'These words go on every account you picked.' : 'Left empty, each account gets its own title and hashtags.'}
            </p>
          </div>

          <fieldset className="min-w-0 space-y-2">
            <legend className="mb-1 text-xs font-medium text-muted-foreground">When</legend>
            <div className="inline-flex rounded-full border border-border p-0.5 text-sm" role="radiogroup" aria-label="When">
              {[{ value: false, text: clip.approvalStatus === 'APPROVED' ? 'Now' : 'When approved' }, { value: true, text: 'At a set time' }].map((option) => (
                <button key={String(option.value)} type="button" role="radio" aria-checked={later === option.value}
                  onClick={() => setLater(option.value)} disabled={busy}
                  className={cn('rounded-full px-3 py-1 font-medium transition-colors duration-150 ease-out motion-reduce:transition-none',
                    later === option.value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground')}>
                  {option.text}
                </button>
              ))}
            </div>
            {later && (
              <div>
                <Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} disabled={busy} aria-label="Posting time" />
                <p className="mt-1 text-xs text-muted-foreground">Your time zone: {timeZoneName()}</p>
              </div>
            )}
          </fieldset>

          <label className="flex cursor-pointer items-start gap-2.5 text-sm">
            <Checkbox checked={future} onChange={(e) => setFuture(e.target.checked)} disabled={busy} className="mt-0.5" />
            <span>
              Send this creator&apos;s future clips here too
              <span className="block text-xs text-muted-foreground">They still wait for approval unless Autopilot is on.</span>
            </span>
          </label>

          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
      )}
    </Dialog>
  );
}
