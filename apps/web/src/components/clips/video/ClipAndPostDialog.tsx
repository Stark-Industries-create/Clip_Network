'use client';

import { PlanOffer, useAutomationPlan } from '@/components/PlanOffer';
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { PlatformIcon, ProfilePhoto } from '@/components/ui/profile-photo';
import { fromLocalInput, timeZoneName, toLocalInput } from '@/components/publishing/PostEditor';
import { humanize } from '@/lib/humanize';
import type { SocialAccount } from '@/lib/saas-types';
import { accountsWord, type Moment } from '@/lib/video-flow';
import { onePerPlatform } from '@/lib/repeat-posts';
import { cn } from '@/lib/utils';
import { RepeatNotice } from '../RepeatNotice';
import { Skeleton } from '@/components/ui/skeleton';

const canPost = (account: SocialAccount) => (account.status ?? 'CONNECTED') === 'CONNECTED';
const storageKey = (workspaceId: string) => `clipnetwork.postTo.${workspaceId}`;

/** The accounts picked last time in this workspace that can still post, or one account per platform. */
function remembered(workspaceId: string, accounts: SocialAccount[]): string[] {
  const open = accounts.filter(canPost).map((account) => account.id);
  try {
    const saved = JSON.parse(window.localStorage.getItem(storageKey(workspaceId)) ?? 'null') as unknown;
    const still = Array.isArray(saved) ? open.filter((id) => saved.includes(id)) : [];
    if (still.length) return still;
  } catch { /* optional */ }
  return onePerPlatform(accounts.filter(canPost)).map((account) => account.id);
}

/**
 * Where and when a clip goes once it is made. The accounts from last time are already ticked, so most of the time this
 * is one press. The button says exactly what it will do.
 */
export function ClipAndPostDialog({ moment, accounts, failed, workspaceId, onClose, onRetry, onSubmit }: {
  /** The moment to clip; null keeps the dialog closed. */
  moment: Moment | null;
  /** null while loading. */
  accounts: SocialAccount[] | null;
  /** The accounts could not be loaded. */
  failed: boolean;
  workspaceId: string;
  onClose: () => void;
  onRetry: () => void;
  onSubmit: (moment: Moment, accountIds: string[], scheduledFor: string | null) => void;
}) {
  const automation = useAutomationPlan();
  const [picked, setPicked] = useState<string[]>([]);
  const [later, setLater] = useState(false);
  const [when, setWhen] = useState('');
  const [error, setError] = useState('');
  const momentId = moment?.id ?? null;

  useEffect(() => {
    if (!momentId || !accounts) return;
    setPicked(remembered(workspaceId, accounts));
    setLater(false);
    setWhen(toLocalInput(new Date(Date.now() + 2 * 3_600_000).toISOString()));
    setError('');
  }, [momentId, accounts, workspaceId]);

  const none = accounts !== null && accounts.length === 0;

  function submit() {
    if (!moment || !picked.length) return;
    const scheduledFor = later ? fromLocalInput(when) : null;
    if (later && (!scheduledFor || new Date(scheduledFor).getTime() <= Date.now())) { setError('Pick a time that has not passed yet.'); return; }
    try { window.localStorage.setItem(storageKey(workspaceId), JSON.stringify(picked)); } catch { /* optional */ }
    onSubmit(moment, picked, scheduledFor);
  }

  function rememberReturn() {
    try { window.sessionStorage.setItem('clipnetwork.afterConnect', window.location.pathname); } catch { /* optional */ }
  }

  return (
    <Dialog
      open={Boolean(moment)}
      onClose={onClose}
      title="Clip and post"
      description={<span className="line-clamp-2">{moment?.title}</span>}
      footer={none ? (
        <>
          <Button variant="ghost" onClick={onClose}>Close</Button>
          <Button asChild><Link href="/social-accounts" onClick={rememberReturn}>Connect an account</Link></Button>
        </>
      ) : (
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} disabled={!accounts || !picked.length}>
            {picked.length ? `${later ? 'Clip and schedule for' : 'Clip and post to'} ${accountsWord(picked.length)}` : 'Pick an account'}
          </Button>
        </>
      )}
    >
      {accounts === null && failed ? (
        <div className="flex items-center justify-between gap-3">
          <p role="alert" className="text-sm text-destructive">Could not load your accounts.</p>
          <Button variant="outline" onClick={onRetry}>Try again</Button>
        </div>
      ) : accounts === null ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading accounts">
          {[0, 1].map((i) => <Skeleton key={i} className="h-12 bg-secondary/60" />)}
        </div>
      ) : none ? (
        <p className="text-sm text-muted-foreground">Connect an account to post.</p>
      ) : (
        <div className="space-y-4">
          <fieldset className="min-w-0">
            <legend className="mb-2 text-xs font-medium text-muted-foreground">Where</legend>
            <ul className="max-h-[40vh] space-y-1.5 overflow-y-auto">
              {accounts.map((account) => {
                const on = picked.includes(account.id);
                const open = canPost(account);
                return (
                  <li key={account.id}>
                    <label className={cn('flex min-h-11 items-center gap-3 rounded-lg border border-border px-3 py-2 transition-colors duration-150 ease-out motion-reduce:transition-none',
                      open ? 'cursor-pointer hover:bg-secondary/60' : 'opacity-60', on && 'border-foreground/40 bg-secondary/40')}>
                      <Checkbox checked={on} disabled={!open} aria-label={`Post to ${account.accountHandle}`}
                        onChange={() => setPicked((now) => (now.includes(account.id) ? now.filter((id) => id !== account.id) : [...now, account.id]))} />
                      <ProfilePhoto src={account.avatarUrl} name={account.accountName} size={28} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{account.accountName}</span>
                        <span className="flex items-center gap-1 text-xs text-muted-foreground">
                          <PlatformIcon platform={account.platform} className="h-3 w-3" />
                          <span className="truncate">{humanize(account.platform)} · {account.accountHandle}</span>
                        </span>
                      </span>
                      {!open && <span className="shrink-0 text-xs text-destructive">Sign in again</span>}
                    </label>
                  </li>
                );
              })}
            </ul>
            <div className="mt-2 empty:hidden">
              <RepeatNotice picked={accounts.filter((account) => picked.includes(account.id))} repeatsByClip={[[]]}
                onKeepOne={() => setPicked(onePerPlatform(accounts.filter((account) => picked.includes(account.id))).map((account) => account.id))} />
            </div>
          </fieldset>
          <fieldset className="min-w-0 space-y-2">
            <legend className="mb-2 text-xs font-medium text-muted-foreground">When</legend>
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="When">
              {[{ value: false, text: 'As soon as it is ready' }, { value: true, text: 'At a set time' }].map((option) => (
                <Button key={option.text} type="button" role="radio" aria-checked={later === option.value} className="whitespace-normal px-2"
                  variant={later === option.value ? 'selected' : 'outline'} onClick={() => { setLater(option.value); setError(''); }}>
                  {option.text}
                </Button>
              ))}
            </div>
            {later && !automation && <PlanOffer>Picking a time is part of Starter.</PlanOffer>}
            {later && automation && (
              <div>
                <Input type="datetime-local" value={when} onChange={(event) => { setWhen(event.target.value); setError(''); }} aria-label="Posting time" />
                <p className="mt-1 text-xs text-muted-foreground">Your time zone: {timeZoneName()}</p>
              </div>
            )}
          </fieldset>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Posts without review. Use Clip only to watch it first.
          </p>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
      )}
    </Dialog>
  );
}
