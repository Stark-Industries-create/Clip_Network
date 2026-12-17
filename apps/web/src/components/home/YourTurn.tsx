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
    <section aria-label="Your turn" className="overflow-hidden rounded-lg border border-border surface">
      <ul className="divide-y divide-border">
        {rows.map((row, index) => {
          const Icon = PROBLEM_ICON[row.key];
          const first = index === 0;
          return (
            <li key={row.key} className={cn('flex flex-col gap-3 px-4 sm:flex-row sm:items-center sm:gap-4', first ? 'py-4' : 'py-3')}>
              <div className="flex min-w-0 flex-1 items-center gap-3">
                {Icon
                  ? <Icon aria-hidden className={cn('h-4 w-4 shrink-0', row.problem ? 'text-destructive' : 'text-muted-foreground')} />
                  : row.thumbnailUrl && <Thumbnail src={row.thumbnailUrl} className={cn('shrink-0 rounded-md object-cover', first ? 'h-14 w-24' : 'h-10 w-16')} />}
                <div className="min-w-0">
                  <p className={cn(first ? 'font-display text-lg font-semibold leading-snug' : 'text-sm font-medium')}>{row.text}</p>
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
