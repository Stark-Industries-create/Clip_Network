'use client';

import React, { useMemo } from 'react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { PlatformIcon } from '@/components/ui/profile-photo';
import { SplitBar, type SplitPart } from '@/components/ui/viz';
import { humanize } from '@/lib/humanize';
import { compactNumber } from '@/lib/chart-colors';
import { HEATMAP_BLOCKS, HEATMAP_DAYS, blockLabel, postingHeatmap } from '@/lib/posting-heatmap';
import { cn } from '@/lib/utils';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';

export interface AccountRow {
  platform: string; accountHandle: string; posts: number; views: number;
  likes: number | null; comments: number | null; weekChangePct: number | null;
}

const panel = 'min-w-0 rounded-xl border border-border surface';
const num = (value: number | null) => (value === null ? '–' : compactNumber(value));

/** Views of the last 7 days against the 7 before, as a small green or red chip; nothing when there is no trend. */
function Trend({ pct }: { pct: number | null }) {
  if (pct === null) return null;
  const up = pct >= 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn('inline-flex items-center gap-0.5 font-mono text-xs tabular-nums', up ? 'text-success' : 'text-destructive')}
      title="Views this week against last week">
      <Icon className="h-3.5 w-3.5" aria-hidden />{up ? '+' : ''}{pct}%
      <span className="sr-only"> views against last week</span>
    </span>
  );
}

/** One card per posting account with its platform numbers, most views first. */
export function AccountCards({ accounts }: { accounts: AccountRow[] }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {accounts.slice(0, 8).map((a) => (
        <li key={`${a.platform}|${a.accountHandle}`} className={cn(panel, 'space-y-4 p-4')}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <PlatformIcon platform={a.platform} className="h-5 w-5 shrink-0" />
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold">{a.accountHandle}</p>
                <p className="text-xs text-muted-foreground">{humanize(a.platform)}</p>
              </div>
            </div>
            <Trend pct={a.weekChangePct} />
          </div>
          <dl className="grid grid-cols-3 gap-2">
            {[['Views', a.views], ['Likes', a.likes], ['Posts', a.posts]].map(([label, value]) => (
              <div key={label as string} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="font-display text-xl font-semibold tabular-nums">{num(value as number | null)}</dd>
              </div>
            ))}
          </dl>
        </li>
      ))}
    </ul>
  );
}

const TONES: SplitPart['tone'][] = ['strong', 'soft', 'faint', 'success', 'warning', 'danger'];

/** How the views split across platforms: one bar, then each platform with its views and share. */
export function PlatformShare({ rows }: { rows: { platform: string; views: number; posts: number }[] }) {
  const sorted = [...rows].sort((a, b) => b.views - a.views);
  const total = sorted.reduce((sum, r) => sum + r.views, 0);
  return (
    <div className={cn(panel, 'space-y-5 p-5')}>
      <div>
        <p className="text-xs text-muted-foreground">Total views</p>
        <p className="font-display text-3xl font-bold tabular-nums">{total.toLocaleString()}</p>
      </div>
      <SplitBar label="Views by platform" legend={false}
        parts={sorted.map((r, i) => ({ key: r.platform, label: humanize(r.platform), value: r.views, tone: TONES[i % TONES.length]! }))} />
      <ul className="divide-y divide-border">
        {sorted.map((r) => (
          <li key={r.platform} className="flex items-center justify-between gap-3 py-2.5 text-sm">
            <span className="flex min-w-0 items-center gap-2">
              <PlatformIcon platform={r.platform} className="h-4 w-4 shrink-0" />
              <span className="truncate">{humanize(r.platform)}</span>
              <span className="text-xs text-muted-foreground">{r.posts} {r.posts === 1 ? 'post' : 'posts'}</span>
            </span>
            <span className="flex items-center gap-3 font-mono tabular-nums">
              {r.views.toLocaleString()}
              <span className="w-10 text-right text-xs text-muted-foreground">{total ? Math.round((r.views / total) * 100) : 0}%</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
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
    <div className={cn(panel, 'space-y-4 p-5')}>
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
