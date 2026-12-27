'use client';

import { PlanOffer, useAutomationPlan } from '@/components/PlanOffer';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { CalendarClock, Loader2, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog } from '@/components/ui/dialog';
import { Input, Textarea } from '@/components/ui/input';
import { PlatformIcon, ProfilePhoto } from '@/components/ui/profile-photo';
import { useAuth } from '@/components/providers/AuthProvider';
import { fromLocalInput, timeZoneName, toLocalInput } from '@/components/publishing/PostEditor';
import { humanize } from '@/lib/humanize';
import { apiRequest, type SocialAccount } from '@/lib/saas-types';
import { futureDefault, rememberAccounts, rememberedAccounts, rememberFuture, startingAccounts } from '@/lib/post-memory';
import { onePerPlatform, repeatsOn, type RepeatPost } from '@/lib/repeat-posts';
import { cn } from '@/lib/utils';
import { AWAITING, postButtonLabel, repeatedTitles } from './post-label';
import { RepeatNotice } from './RepeatNotice';
import { Skeleton } from '@/components/ui/skeleton';

export type PostableClip = { id: string; title: string; approvalStatus: string; executionStatus: string; creatorId?: string | null };

type Posted = { created: number; skipped: number; published: number; routed: number; waitingForApproval: boolean; scheduledFor: string | null };

/** YouTube takes the caption's first line as the video title (at most 100 characters) and the rest as the description. */
const YOUTUBE_TITLE = 100;

const accountsWord = (n: number) => `${n} ${n === 1 ? 'account' : 'accounts'}`;

/**
 * Post one clip to the accounts a person ticks: a title and hashtags per account (or the same words for all), now
 * or at a set time, and optionally every future clip of the creator too. No posting rule is needed first. Accounts the clip already posts to stay
 * ticked and locked; accounts that need a new sign-in cannot be picked.
 */
export function PostClipDialog({ clip, open, onClose, onDone, note }: {
  clip: PostableClip;
  /** A note for the team, saved with the approval when this window approves the clip. */
  note?: string | undefined;
  open: boolean;
  onClose: () => void;
  onDone?: () => Promise<void> | void;
}) {
  const { token, notify, permissions, workspace } = useAuth();
  const automation = useAutomationPlan();
  const canReview = permissions.includes('clip.review');
  const [accounts, setAccounts] = useState<SocialAccount[] | null>(null);
  const [already, setAlready] = useState<Set<string>>(new Set());
  const [repeats, setRepeats] = useState<RepeatPost[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // One caption for every account, or a caption each: suggested ones until a person changes them.
  const [same, setSame] = useState(false);
  const [caption, setCaption] = useState('');
  const [suggested, setSuggested] = useState<Record<string, string>>({});
  const [written, setWritten] = useState<Record<string, string>>({});
  const [suggesting, setSuggesting] = useState(false);
  const [later, setLater] = useState(false);
  const [when, setWhen] = useState('');
  const [future, setFuture] = useState(futureDefault);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Accounts or this clip's posts could not be read. Shown as its own state, never as "no accounts", so nobody is
  // sent to reconnect working accounts or offered an account that is already posting this clip.
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open || !token) return;
    let live = true;
    setAccounts(null);
    setLoadFailed(false);
    setError('');
    setSame(false);
    setCaption('');
    setSuggested({});
    setWritten({});
    void Promise.all([
      apiRequest<SocialAccount[]>('/api/v1/social-accounts', { token }),
      apiRequest<{ publishPosts?: { socialAccountId: string; status: string; externalPostId?: string | null; errorMessage?: string | null }[] }>(`/api/v1/clips/${clip.id}`, { token }),
      // Only for the warning about repeats, so the window works without it.
      apiRequest<Record<string, RepeatPost[]>>(`/api/v1/clips/repeats?ids=${clip.id}`, { token }).catch(() => null),
    ]).then(([list, detail, elsewhere]) => {
      if (!live) return;
      if (!list.ok || !detail.ok) { setLoadFailed(true); return; }
      const connected = list.json.data ?? [];
      // A post cancelled before it went out can be made again.
      const posting = new Set((detail.json.data?.publishPosts ?? []).filter((post) => post.status !== 'CANCELLED' || post.externalPostId || post.errorMessage).map((post) => post.socialAccountId));
      setAccounts(connected);
      setAlready(posting);
      const known = (elsewhere?.ok && elsewhere.json.data?.[clip.id]) || [];
      setRepeats(known);
      // Start with the accounts last used for this creator's clips; with none, one account per platform.
      const open = connected.filter((a) => (a.status ?? 'CONNECTED') === 'CONNECTED' && !posting.has(a.id));
      setPicked(new Set(startingAccounts(open, rememberedAccounts(clip.creatorId), known)));
    }).catch(() => { if (live) setLoadFailed(true); });
    return () => { live = false; };
  }, [open, token, clip.id, clip.title, clip.creatorId, attempt]);

  // Picked accounts in the order shown, so the first one keeps the strongest title.
  const pickedIds = (accounts ?? []).filter((account) => picked.has(account.id)).map((account) => account.id);
  const pickedKey = pickedIds.join(',');
  const pickedAccounts = (accounts ?? []).filter((account) => picked.has(account.id));

  // Titles depend on which accounts are picked together, so ask again when that changes. Written ones stay.
  useEffect(() => {
    if (!open || !token || same || !pickedKey) { setSuggesting(false); return; }
    let live = true;
    setSuggesting(true);
    const timer = setTimeout(() => {
      void apiRequest<{ captions: Record<string, string> }>(`/api/v1/clips/${clip.id}/posts/preview`, {
        method: 'POST', token, body: { socialAccountIds: pickedKey.split(',') },
      }).then((res) => {
        if (!live) return;
        // Without suggestions the fields stay empty and the server writes the captions when it posts.
        setSuggested(res.ok ? res.json.data?.captions ?? {} : {});
        setSuggesting(false);
      });
    }, 200);
    return () => { live = false; clearTimeout(timer); };
  }, [open, token, clip.id, pickedKey, same]);

  const captionOf = (id: string) => written[id] ?? suggested[id] ?? '';
  const repeated = same ? new Set<string>() : repeatedTitles(Object.fromEntries(pickedIds.map((id) => [id, captionOf(id)])));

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
    const empty = same ? undefined : accounts?.find((a) => picked.has(a.id) && suggested[a.id] !== undefined && !captionOf(a.id).trim());
    if (same && !caption.trim()) { setError('Write a caption, or choose a title per account.'); return; }
    if (empty) { setError(`Write a title for ${empty.accountHandle}.`); return; }
    setBusy(true);
    setError('');
    const captions = Object.fromEntries(pickedIds.map((id) => [id, captionOf(id).trim()]).filter(([, text]) => text));
    const res = await apiRequest<Posted>(`/api/v1/clips/${clip.id}/posts`, {
      method: 'POST', token,
      body: {
        socialAccountIds: pickedIds, scheduledFor, alsoRouteFuture: future,
        ...(same ? { captionText: caption.trim() || undefined } : Object.keys(captions).length ? { captions } : {}),
      },
    });
    if (!res.ok || !res.json.data) {
      setBusy(false);
      setError(typeof res.json.error === 'string' ? res.json.error : 'Could not post this clip. Try again.');
      return;
    }
    const result = res.json.data;
    rememberAccounts(clip.creatorId, pickedIds);
    rememberFuture(future);
    const at = scheduledFor ? new Date(scheduledFor).toLocaleString() : '';
    let message: string;
    if (!result.waitingForApproval) {
      message = at ? `Scheduled for ${at}.` : `Posting to ${accountsWord(picked.size)}.`;
    } else if (AWAITING.includes(clip.approvalStatus) && canReview) {
      const decided = await apiRequest(`/api/v1/clips/${clip.id}/decision`, {
        method: 'POST', token, body: { decision: 'APPROVED', ...(note?.trim() ? { notes: note.trim() } : {}), ...(scheduledFor ? { scheduledFor } : {}) },
      });
      message = !decided.ok
        ? 'Posts are ready. They go out once the clip is approved.'
        : at ? `Approved and scheduled for ${at}.` : `Approved. Posting to ${accountsWord(picked.size)}.`;
    } else {
      message = 'Posts are ready. They go out once the clip is approved.';
    }
    if (result.routed) message += " This creator's next clips will go there too.";
    setBusy(false);
    // The ending points at where the post can be followed, not only a passing message.
    notify(message, 'success', { label: 'See it in the calendar', href: '/calendar' });
    onClose();
    await onDone?.();
  }

  const none = !loadFailed && accounts !== null && accounts.length === 0;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Post to accounts"
      description={<span className="line-clamp-2">{clip.title}</span>}
      className="max-w-lg"
      footer={loadFailed ? (
        <>
          <Button variant="ghost" onClick={onClose}>Close</Button>
          <Button variant="outline" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
        </>
      ) : none ? (
        <>
          <Button variant="ghost" onClick={onClose}>Close</Button>
          <Button asChild><Link href="/social-accounts" onClick={rememberReturn}>Connect an account</Link></Button>
        </>
      ) : (
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => void submit()} disabled={busy || accounts === null || picked.size === 0 || (suggesting && !same)}
            title={suggesting && !same ? 'Writing titles for each account…' : undefined}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : later ? <CalendarClock className="h-4 w-4" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />}
            {label}
          </Button>
        </>
      )}
    >
      {loadFailed ? (
        <p role="alert" className="text-sm text-muted-foreground">
          Could not load your accounts. Nothing was posted.
        </p>
      ) : accounts === null ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading accounts">
          {[0, 1].map((i) => <Skeleton key={i} className="h-12 bg-secondary/60" />)}
        </div>
      ) : none ? (
        <p className="text-sm text-muted-foreground">
          Connect YouTube, TikTok, Instagram, Facebook or X once, and every clip can go out from here in one click.
        </p>
      ) : (
        <div className="space-y-4">
          <fieldset className="min-w-0">
            <legend className="mb-2 text-xs font-medium text-muted-foreground">Where it goes</legend>
            <div className="mb-2 inline-flex rounded-full border border-border p-0.5 text-sm" role="radiogroup" aria-label="Title and hashtags">
              {[{ value: false, text: 'Title per account' }, { value: true, text: 'Same for all' }].map((option) => (
                <button key={String(option.value)} type="button" role="radio" aria-checked={same === option.value}
                  onClick={() => setSame(option.value)} disabled={busy}
                  className={cn('min-h-8 rounded-full px-3 py-1 font-medium transition-colors duration-150 ease-out motion-reduce:transition-none pointer-coarse:min-h-11 pointer-coarse:px-4',
                    same === option.value ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground')}>
                  {option.text}
                </button>
              ))}
            </div>
            <ul className="max-h-[45vh] space-y-1.5 overflow-y-auto">
              {accounts.map((account) => {
                const set = already.has(account.id);
                const signedOut = (account.status ?? 'CONNECTED') !== 'CONNECTED';
                const disabled = set || signedOut || busy;
                const text = captionOf(account.id);
                const onYouTube = account.platform === 'YOUTUBE_SHORTS';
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
                      {!set && !signedOut && repeatsOn(account, repeats).some((r) => r.live) && <span className="shrink-0 text-xs text-warning">Repeat</span>}
                      {set && <span className="shrink-0 text-xs text-muted-foreground">Already set</span>}
                      {signedOut && !set && <span className="shrink-0 text-xs text-destructive">Sign in again</span>}
                    </label>
                    {!same && picked.has(account.id) && (
                      <div className="mt-1.5 mb-3 px-1">
                        <Textarea value={text} rows={onYouTube ? 6 : 2} maxLength={5000} disabled={busy} className="min-h-[56px]"
                          aria-label={`Title and hashtags for ${account.accountHandle}`} aria-describedby={`words-${account.id}`}
                          placeholder={suggesting ? 'Writing a title…' : 'A title and hashtags are added when it posts'}
                          onChange={(e) => { const value = e.target.value; setWritten((now) => ({ ...now, [account.id]: value })); setError(''); }} />
                        <p id={`words-${account.id}`} className="mt-1 flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
                          <span className={cn(repeated.has(account.id) && 'text-warning')}>
                            {repeated.has(account.id) ? 'Same title as another account'
                              : onYouTube && (text.trim().split('\n')[0] ?? '').length > YOUTUBE_TITLE ? `YouTube’s title is the first line, up to ${YOUTUBE_TITLE} characters with hashtags` : onYouTube && text.trim() ? 'First line is the YouTube title, the rest the description' : ''}
                          </span>
                          {written[account.id] !== undefined && suggested[account.id] !== undefined && written[account.id] !== suggested[account.id] && (
                            <button type="button" disabled={busy} className="font-medium text-primary hover:underline"
                              onClick={() => setWritten(({ [account.id]: _dropped, ...rest }) => rest)}>
                              Use the suggestion
                            </button>
                          )}
                        </p>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            {/* Under the list, so ticking an account never moves the next one away from the pointer. */}
            <div className="mt-2 empty:hidden">
              <RepeatNotice picked={pickedAccounts} repeatsByClip={[repeats]} disabled={busy}
                onKeepOne={() => setPicked(new Set(onePerPlatform(pickedAccounts, repeats).map((account) => account.id)))} />
            </div>
            <Link href="/social-accounts" onClick={rememberReturn} className="mt-2 inline-flex min-h-6 items-center text-xs font-medium text-primary hover:underline pointer-coarse:min-h-11">
              + Connect another account
            </Link>
          </fieldset>

          {same && <div>
            <label htmlFor={`caption-${clip.id}`} className="mb-1.5 block text-xs font-medium text-muted-foreground">Caption</label>
            <Textarea id={`caption-${clip.id}`} value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={5000} rows={3} disabled={busy}
              placeholder={clip.title} aria-describedby={`caption-help-${clip.id}`} />
            <p id={`caption-help-${clip.id}`} className="mt-1 text-xs text-muted-foreground">
              {caption.trim() ? 'These words go on every account you picked.' : 'Write the words for every account you picked.'}
            </p>
          </div>}

          <fieldset className="min-w-0 space-y-2">
            <legend className="mb-1 text-xs font-medium text-muted-foreground">When</legend>
            <div className="inline-flex rounded-full border border-border p-0.5 text-sm" role="radiogroup" aria-label="When">
              {[{ value: false, text: clip.approvalStatus === 'APPROVED' ? 'Now' : 'When approved' }, { value: true, text: 'At a set time' }].map((option) => (
                <button key={String(option.value)} type="button" role="radio" aria-checked={later === option.value}
                  onClick={() => setLater(option.value)} disabled={busy}
                  className={cn('min-h-8 rounded-full px-3 py-1 font-medium transition-colors duration-150 ease-out motion-reduce:transition-none pointer-coarse:min-h-11 pointer-coarse:px-4',
                    later === option.value ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground')}>
                  {option.text}
                </button>
              ))}
            </div>
            {workspace?.hdClips && (workspace.hdClips.left > 0
              ? <p className="text-xs text-muted-foreground">Posts in full HD with no watermark. You have {workspace.hdClips.left} of {workspace.hdClips.limit} left this month.</p>
              : <PlanOffer>Your HD clips are used up, so this posts with a watermark. On Starter none has one.</PlanOffer>)}
            {later && !automation && <PlanOffer>Picking a time is part of Starter.</PlanOffer>}
            {later && automation && (
              <div>
                <Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} disabled={busy} aria-label="Posting time"
                  min={toLocalInput(new Date().toISOString())} />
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

          {repeated.size > 0 && (
            <p role="status" className="text-xs text-warning">{repeated.size} of {pickedIds.length} accounts share a title. Change the marked ones, or post them as they are.</p>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
      )}
    </Dialog>
  );
}
