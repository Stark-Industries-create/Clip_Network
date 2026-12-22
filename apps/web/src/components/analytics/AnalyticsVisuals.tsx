'use client';

import React, { useMemo } from 'react';
import { PlatformIcon } from '@/components/ui/profile-photo';
import { humanize } from '@/lib/humanize';
import { compactNumber } from '@/lib/chart-colors';
import { HEATMAP_BLOCKS, HEATMAP_DAYS, blockLabel, postingHeatmap } from '@/lib/posting-heatmap';
import { cn } from '@/lib/utils';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';

export interface AccountRow {
  platform: string; accountHandle: string; posts: number; views: number;
  likes: number | null; comments: number | null; weekChangePct: number | null;
}

/** Posting accounts by views, each with its share of all views. */
export function AccountList({ accounts }: { accounts: AccountRow[] }) {
  const total = accounts.reduce((sum, account) => sum + account.views, 0);
  return (
    <ul className="divide-y divide-border">
      {accounts.map((account) => {
        const share = total ? Math.round((account.views / total) * 100) : 0;
        return (
          <li key={`${account.platform}|${account.accountHandle}`} className="py-3">
            <div className="flex items-center gap-3">
              <PlatformIcon platform={account.platform} className="h-5 w-5 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{account.accountHandle}</p>
                <p className="text-xs text-muted-foreground">{humanize(account.platform)} · {account.posts} {account.posts === 1 ? 'post' : 'posts'}</p>
              </div>
              <p className="w-16 text-right text-sm font-medium tabular-nums" title={`${account.views.toLocaleString()} views, ${share}% of all`}>{compactNumber(account.views)}</p>
            </div>
            <span aria-hidden className="mt-2 block h-1 overflow-hidden rounded-full bg-secondary">
              <span className="block h-full rounded-full bg-foreground/70" style={{ width: `${share}%` }} />
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Average views per post by weekday and three-hour block, in the viewer's time zone. Darker cells did better;
 * empty cells had no posts. Each cell's numbers are in its label for screen readers and on hover.
 */
export function PostingTimes({ times }: { times: { publishedAt: string; views: number }[] }) {
  const map = useMemo(() => postingHeatmap(times), [times]);
  const best = map.rows.flatMap((row, r) => row.map((cell, c) => ({ cell, r, c }))).sort((a, b) => b.cell.avgViews - a.cell.avgViews)[0];
  return (
    <div className="min-w-0 space-y-4">
      <p className="text-sm text-muted-foreground">
        {best && best.cell.posts
          ? <>Best so far: <span className="font-medium text-foreground">{HEATMAP_DAYS[best.r]!.label} {blockLabel(HEATMAP_BLOCKS[best.c]!)}</span>, {compactNumber(best.cell.avgViews)} views a post.</>
          : 'Times appear once posts have platform numbers.'}
      </p>
      <div className="overflow-x-auto">
        {/* Fixed layout keeps every time column the same width, whatever its label. */}
        <Table className="min-w-[420px] table-fixed border-separate border-spacing-1">
          <caption className="sr-only">Average views per post by day and time posted, in your time zone</caption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col" className="w-10" />
              {HEATMAP_BLOCKS.map((h) => <TableHead key={h} scope="col">{blockLabel(h)}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {map.rows.map((row, r) => (
              <TableRow key={HEATMAP_DAYS[r]!.label}>
                <TableHead scope="row" className="pr-1 text-left">{HEATMAP_DAYS[r]!.label}</TableHead>
                {row.map((cell, c) => {
                  const share = map.max ? cell.avgViews / map.max : 0;
                  const text = cell.posts
                    ? `${HEATMAP_DAYS[r]!.label} ${blockLabel(HEATMAP_BLOCKS[c]!)}: ${cell.avgViews.toLocaleString()} views a post from ${cell.posts} ${cell.posts === 1 ? 'post' : 'posts'}`
                    : `${HEATMAP_DAYS[r]!.label} ${blockLabel(HEATMAP_BLOCKS[c]!)}: no posts`;
                  return (
                    <TableCell key={c} title={text} className="h-7 rounded-[4px] bg-secondary p-0">
                      <span className="sr-only">{text}</span>
                      {cell.posts > 0 && (
                        <span aria-hidden className="block h-full w-full rounded-[4px] bg-foreground" style={{ opacity: 0.15 + share * 0.85 }} />
                      )}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="flex items-center gap-2 text-xs text-muted-foreground" aria-hidden>
        <span>Fewer views</span>
        {[0.15, 0.4, 0.65, 1].map((o) => <span key={o} className="h-2.5 w-5 rounded-sm bg-foreground" style={{ opacity: o }} />)}
        <span>More views</span>
      </div>
    </div>
  );
}
