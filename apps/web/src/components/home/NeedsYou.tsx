'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AlertTriangle, CalendarClock, CheckCircle2, ChevronRight, KeyRound, ListChecks, Radio, type LucideIcon } from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { AWAITING } from '@/components/clips/post-label';
import { apiRequest, type SocialAccount } from '@/lib/saas-types';
import { cn } from '@/lib/utils';

type Row = { key: string; icon: LucideIcon; tone: 'action' | 'problem' | 'info'; text: string; cta: string; href: string };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The first thing Home shows after the paste box: what is waiting on a person right now, each with the
 * one button that clears it. Problems first, then decisions, then good news. When nothing waits it says so
 * in one line, so people learn that an empty list means the work is done.
 */
export function NeedsYou({ clips, posts, failingChannels }: {
  clips: { approvalStatus?: string; executionStatus: string }[];
  posts: { status: string; scheduledFor?: string | null }[];
  failingChannels: { id: string }[];
}) {
  const { token } = useAuth();
  const [accounts, setAccounts] = useState<SocialAccount[] | null>(null);

  useEffect(() => {
    if (!token) return;
    void apiRequest<SocialAccount[]>('/api/v1/social-accounts', { token })
      .then((res) => setAccounts(res.ok ? res.json.data ?? [] : []))
      .catch(() => setAccounts([]));
  }, [token]);

  if (accounts === null) return null;

  const waiting = clips.filter((c) => c.executionStatus === 'COMPLETED' && AWAITING.includes(c.approvalStatus ?? '')).length;
  const failed = posts.filter((p) => p.status === 'FAILED').length;
  const signedOut = accounts.filter((a) => (a.status ?? 'CONNECTED') !== 'CONNECTED').length;
  const soon = Date.now() + 24 * 60 * 60_000;
  const upcoming = posts.filter((p) => p.scheduledFor && new Date(p.scheduledFor).getTime() <= soon && p.status !== 'FAILED').length;

  const rows: Row[] = [
    ...(failed ? [{ key: 'failed', icon: AlertTriangle, tone: 'problem' as const, text: `${plural(failed, 'post', 'posts')} did not go out`, cta: 'Fix posts', href: '/calendar?view=list' }] : []),
    ...(signedOut ? [{ key: 'accounts', icon: KeyRound, tone: 'problem' as const, text: `${plural(signedOut, 'account needs', 'accounts need')} a new sign-in`, cta: 'Sign in', href: '/social-accounts' }] : []),
    ...(failingChannels.length ? [{ key: 'channels', icon: Radio, tone: 'problem' as const, text: `${plural(failingChannels.length, 'channel', 'channels')} could not be checked`, cta: 'Fix channel', href: failingChannels.length === 1 ? `/creators/${failingChannels[0].id}` : '/creators' }] : []),
    ...(waiting ? [{ key: 'approve', icon: ListChecks, tone: 'action' as const, text: `${plural(waiting, 'clip is', 'clips are')} ready for your OK`, cta: 'Review clips', href: '/approvals' }] : []),
    ...(upcoming ? [{ key: 'upcoming', icon: CalendarClock, tone: 'info' as const, text: `${plural(upcoming, 'post goes', 'posts go')} out in the next 24 hours`, cta: 'Open calendar', href: '/calendar' }] : []),
  ];

  if (rows.length === 0) {
    return (
      <div className="flex items-center gap-2.5 rounded-xl border border-border bg-card/60 px-4 py-3 text-sm">
        <CheckCircle2 className="h-4 w-4 shrink-0 text-primary" aria-hidden />
        <span className="text-muted-foreground">Nothing needs you right now. New clips show up here as they are made.</span>
      </div>
    );
  }

  return (
    <section aria-labelledby="needs-you-title" className="rounded-xl border border-border bg-card/60">
      <h2 id="needs-you-title" className="border-b border-border px-4 py-2.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
        Needs you
      </h2>
      <ul className="divide-y divide-border">
        {rows.map((row) => (
          <li key={row.key}>
            <Link href={row.href}
              className="group flex items-center gap-3 px-4 py-3 text-sm outline-none transition-colors duration-150 ease-out motion-reduce:transition-none hover:bg-secondary/50 focus-visible:bg-secondary/50">
              <row.icon className={cn('h-4 w-4 shrink-0', row.tone === 'problem' ? 'text-destructive' : row.tone === 'action' ? 'text-primary' : 'text-muted-foreground')} aria-hidden />
              <span className="min-w-0 flex-1 truncate">{row.text}</span>
              <span className={cn('inline-flex shrink-0 items-center gap-0.5 text-xs font-medium',
                row.tone === 'info' ? 'text-muted-foreground group-hover:text-foreground' : 'text-primary')}>
                {row.cta}<ChevronRight className="h-3.5 w-3.5 transition-transform duration-150 ease-out group-hover:translate-x-0.5 motion-reduce:transition-none" aria-hidden />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
