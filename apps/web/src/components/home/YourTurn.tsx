'use client';

import Link from 'next/link';
import { AlertTriangle, KeyRound, Radio, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Thumbnail } from '@/components/ui/profile-photo';
import type { TurnRow } from '@/lib/home-turn';
import { cn } from '@/lib/utils';

const PROBLEM_ICON: Partial<Record<TurnRow['key'], LucideIcon>> = { posts: AlertTriangle, accounts: KeyRound, channels: Radio };

/**
 * The first thing on Home: what waits on the person, each with the one button that does it. The first row is the next
 * thing to do and has Home's only lime button. Not shown at all when nothing waits.
 */
export function YourTurn({ rows }: { rows: TurnRow[] }) {
  if (!rows.length) return null;
  return (
    <section aria-labelledby="your-turn-title">
      {/* Same heading size and gap as "Make clips" beside it, so both columns start on one line. */}
      <h2 id="your-turn-title" className="font-display text-base font-semibold leading-tight">Waiting for you</h2>
      <ul className="mt-3 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
        {rows.map((row, index) => {
          const Icon = PROBLEM_ICON[row.key];
          const first = index === 0;
          return (
            <li key={row.key} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:gap-4">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                {/* One picture slot for every row, so the text of each row starts at the same place. */}
                <span className="flex h-12 w-20 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted">
                  {Icon
                    ? <Icon aria-hidden className={cn('h-4 w-4', row.problem ? 'text-destructive' : 'text-muted-foreground')} />
                    : row.thumbnailUrl && <Thumbnail src={row.thumbnailUrl} className="h-full w-full rounded-none object-cover" />}
                </span>
                <div className="min-w-0">
                  <p className={cn(first ? 'text-base font-semibold leading-snug' : 'text-sm font-medium')}>{row.text}</p>
                  {row.detail && <p className="truncate text-sm text-muted-foreground">{row.detail}</p>}
                  {row.more && <Link href={row.more.href} className="mt-0.5 inline-block text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">{row.more.label}</Link>}
                </div>
              </div>
              <Button asChild size={first ? 'lg' : 'default'} variant={first ? 'default' : 'outline'} className="shrink-0 sm:min-w-40">
                <Link href={row.href}>{row.cta}</Link>
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
