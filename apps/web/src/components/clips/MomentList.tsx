'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Play, Scissors, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { PlatformIcon } from '@/components/ui/profile-photo';
import { clock } from '@/components/ReplayStart';
import { humanize } from '@/lib/humanize';
import { upgradeHref } from '@/lib/upgrade';
import { cn } from '@/lib/utils';
import { apiRequest } from '@/lib/saas-types';

export type Moment = {
  id: string; startSec: number; endSec: number; durationSec: number; category: string; totalScore: number;
  reason: string | null; title: string | null; transcript: string;
};

type Account = { id: string; accountName: string; platform: string };

/** The value a datetime-local input needs for a date, in the browser's own time zone. */
function localInput(date: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * The best moments found in a video, strongest first, none rendered yet. Each can be played in the page's player,
 * made into a clip ("Clip", which then waits in Review), or made and posted in one go ("Clip & post", to the
 * chosen accounts, now or at a time). Only the moments picked here use the month's clips.
 */
export function MomentList({ moments, playing, onPreview, onClipped }: {
  moments: Moment[];
  /** The moment playing in the player, if any. */
  playing: string | null;
  onPreview: (moment: Moment) => void;
  onClipped: () => void | Promise<void>;
}) {
  const { token, notify, workspace } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [posting, setPosting] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [when, setWhen] = useState<'now' | 'later'>('now');
  const [at, setAt] = useState(() => localInput(new Date(Date.now() + 2 * 3600_000)));

  useEffect(() => {
    if (!posting || accounts || !token) return;
    void apiRequest<Account[]>('/api/v1/social-accounts', { token }).then((res) => {
      const list = res.ok && Array.isArray(res.json.data) ? res.json.data : [];
      setAccounts(list);
      setChosen(list.map((account) => account.id));
    });
  }, [accounts, posting, token]);

  async function clip(moment: Moment, post: boolean) {
    if (!token || busy) return;
    setBusy(moment.id);
    const scheduledFor = post && when === 'later' ? new Date(at).toISOString() : undefined;
    const res = await apiRequest<{ clipId: string; created: boolean; posts: number }>(`/api/v1/highlights/${moment.id}/clip`, {
      method: 'POST', token, body: post ? { post: true, accountIds: chosen, ...(scheduledFor ? { scheduledFor } : {}) } : {},
    });
    setBusy(null);
    if (!res.ok || !res.json.data) {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not make this clip. Try again.', 'error',
        res.status === 402 ? { label: 'Upgrade', href: upgradeHref(workspace?.planTier) } : undefined);
      return;
    }
    const { clipId, posts } = res.json.data;
    setPosting(null);
    notify(post
      ? posts ? `Making the clip. It posts to ${posts} ${posts === 1 ? 'account' : 'accounts'} ${scheduledFor ? 'at the time you picked' : 'as soon as it is ready'}.`
        : 'Making the clip. None of the chosen accounts can take it, so it waits in Review.'
      : 'Making the clip. It waits in Review when it is ready.', 'success', { label: 'Open clip', href: `/clips/${clipId}` });
    await onClipped();
  }

  return (
    <ol className="divide-y divide-border rounded-md border border-border bg-card">
      {moments.map((moment, index) => {
        const open = posting === moment.id;
        const working = busy === moment.id;
        return (
          <li key={moment.id} className={cn('p-3', playing === moment.id && 'bg-primary/5')}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
              <button type="button" onClick={() => onPreview(moment)} aria-label={`Play moment ${index + 1} in the player`}
                className="flex shrink-0 items-center gap-2 self-start rounded-sm border border-border px-2 py-1 font-mono text-xs tabular-nums text-muted-foreground transition-colors hover:border-primary/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <Play className={cn('h-3 w-3', playing === moment.id && 'fill-current text-primary')} />
                {clock(moment.startSec)}
                <span className="text-muted-foreground/70">{Math.round(moment.durationSec)}s</span>
              </button>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-sm font-medium">{moment.title ?? `Moment ${index + 1}`}</span>
                  {moment.category !== 'OTHER' && <span className="font-mono text-[11px] text-muted-foreground">{humanize(moment.category)}</span>}
                </div>
                {moment.transcript && <p className="line-clamp-2 text-xs text-muted-foreground">&ldquo;{moment.transcript}&rdquo;</p>}
                {moment.reason && <p className="line-clamp-1 text-[11px] text-muted-foreground/80">{moment.reason}</p>}
              </div>
              <div className="flex shrink-0 gap-2">
                <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void clip(moment, false)}>
                  <Scissors className="mr-1.5 h-3.5 w-3.5" /> {working && !open ? 'Starting…' : 'Clip'}
                </Button>
                {/* Outlined like Clip: lime is kept for the one action that sends, inside the open panel. */}
                <Button size="sm" variant={open ? 'secondary' : 'outline'} disabled={Boolean(busy)} aria-expanded={open} onClick={() => setPosting(open ? null : moment.id)}>
                  <Send className="mr-1.5 h-3.5 w-3.5" /> Clip &amp; post
                </Button>
              </div>
            </div>

            {open && (
              <div className="mt-3 space-y-3 rounded-md border border-border bg-background p-3 text-xs">
                {accounts === null ? (
                  <p role="status" className="text-muted-foreground">Loading your accounts…</p>
                ) : accounts.length === 0 ? (
                  <p>
                    No accounts are connected yet. <Link href="/social-accounts" className="text-primary underline-offset-2 hover:underline">Connect one</Link>, or use Clip now and post it later from Review.
                  </p>
                ) : (
                  <fieldset className="space-y-2">
                    <legend className="mb-1 font-medium">Post to</legend>
                    <div className="flex flex-wrap gap-2">
                      {accounts.map((account) => {
                        const on = chosen.includes(account.id);
                        return (
                          <label key={account.id} className={cn('flex cursor-pointer items-center gap-2 rounded-sm border px-2 py-1.5',
                            on ? 'border-primary/70 bg-primary/5' : 'border-border')}>
                            <input type="checkbox" checked={on} onChange={() => setChosen(on ? chosen.filter((id) => id !== account.id) : [...chosen, account.id])} />
                            <PlatformIcon platform={account.platform} />
                            <span>{account.accountName}</span>
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                )}
                <fieldset className="flex flex-wrap items-center gap-3">
                  <legend className="sr-only">When to post</legend>
                  <label className="flex items-center gap-1.5"><input type="radio" name={`when-${moment.id}`} checked={when === 'now'} onChange={() => setWhen('now')} /> As soon as it is ready</label>
                  <label className="flex items-center gap-1.5"><input type="radio" name={`when-${moment.id}`} checked={when === 'later'} onChange={() => setWhen('later')} /> At</label>
                  <input type="datetime-local" aria-label="Posting time" value={at} disabled={when !== 'later'} onChange={(event) => setAt(event.target.value)}
                    className="h-8 rounded-sm border border-input bg-background px-2 font-mono text-xs disabled:opacity-50" />
                </fieldset>
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setPosting(null)}>Cancel</Button>
                  <Button size="sm" disabled={Boolean(busy) || !accounts?.length || !chosen.length} onClick={() => void clip(moment, true)}>
                    {working ? 'Starting…' : when === 'later' ? 'Clip and schedule' : 'Clip and post'}
                  </Button>
                </div>
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
