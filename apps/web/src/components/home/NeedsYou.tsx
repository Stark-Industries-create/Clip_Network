'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AlertTriangle, CalendarClock, CheckCircle2, ChevronRight, KeyRound, Radio, type LucideIcon } from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest, type SocialAccount } from '@/lib/saas-types';
import { cn } from '@/lib/utils';
import { Panel } from '@/components/ui/section';

type Row = { key: string; icon: LucideIcon; tone: 'action' | 'problem' | 'info'; text: string; cta: string; href: string };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The first thing Home shows after the paste box: what is waiting on a person right now, each with the
 * one button that clears it. Problems first, then decisions, then good news. When nothing waits it says so
 * in one line, so people learn that an empty list means the work is done.
 */
export function NeedsYou({ clips, posts, failingChannels, reviewWaiting = 0 }: {
  clips: { approvalStatus?: string; executionStatus: string }[];
  posts: { status: string; scheduledFor?: string | null }[];
  failingChannels: { id: string }[];
  /** Clips waiting for review, shown by Home above everything else; with only those, this panel stays away. */
  reviewWaiting?: number;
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

  const failed = posts.filter((p) => p.status === 'FAILED').length;
  const signedOut = accounts.filter((a) => (a.status ?? 'CONNECTED') !== 'CONNECTED').length;
  const soon = Date.now() + 24 * 60 * 60_000;
  const upcoming = posts.filter((p) => p.scheduledFor && new Date(p.scheduledFor).getTime() <= soon && p.status !== 'FAILED').length;

  const rows: Row[] = [
    ...(failed ? [{ key: 'failed', icon: AlertTriangle, tone: 'problem' as const, text: `${plural(failed, 'post', 'posts')} did not go out`, cta: 'Fix posts', href: '/calendar?view=list' }] : []),
    ...(signedOut ? [{ key: 'accounts', icon: KeyRound, tone: 'problem' as const, text: `${plural(signedOut, 'account needs', 'accounts need')} a new sign-in`, cta: 'Sign in', href: '/social-accounts' }] : []),
    ...(failingChannels.length ? [{ key: 'channels', icon: Radio, tone: 'problem' as const, text: `${plural(failingChannels.length, 'channel', 'channels')} could not be checked`, cta: 'Fix channel', href: failingChannels.length === 1 ? `/creators/${failingChannels[0].id}` : '/creators' }] : []),
    // Clips waiting for review are not listed here: Home puts them above everything else, as its one lime action.
    ...(upcoming ? [{ key: 'upcoming', icon: CalendarClock, tone: 'info' as const, text: `${plural(upcoming, 'post goes', 'posts go')} out in the next 24 hours`, cta: 'Open calendar', href: '/calendar' }] : []),
  ];

  // "Nothing needs you" would contradict Home's review banner, so with only reviews waiting the panel is left out.
  if (rows.length === 0 && reviewWaiting > 0) return null;
  // One panel either way, so the page keeps its shape when the last item is dealt with.
  return (
    <Panel title="Needs you" count={rows.length || undefined} bodyClassName="p-0">
      {rows.length === 0 ? (
        <p className="flex items-center gap-2.5 px-4 py-3 text-sm text-muted-foreground">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          Nothing needs you right now. New clips show up here as they are made.
        </p>
      ) : (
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
      )}
    </Panel>
  );
}
