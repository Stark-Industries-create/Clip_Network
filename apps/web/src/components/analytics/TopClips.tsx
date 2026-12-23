'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { PlatformIcon, Thumbnail } from '@/components/ui/profile-photo';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export interface PostRow {
  postId: string; clipId: string; title: string; platform: string; accountHandle: string; publishedAt: string | null;
  views: number | null; likes: number | null; comments: number | null; shares: number | null;
  /** Missing from older API builds. */
  avgViewPct?: number | null; thumbnailUrl?: string | null;
  source: 'PLATFORM' | 'SAMPLE' | 'WAITING'; metricsError?: string | null;
}

const FIRST = 5;
const show = (value: number | null | undefined, suffix = '') => (value === null || value === undefined ? '–' : `${value.toLocaleString()}${suffix}`);

/** Posted clips, most views first. A row that is not counted yet says why under its title instead of in a column. */
export function TopClips({ posts }: { posts: PostRow[] }) {
  const [all, setAll] = useState(false);
  const best = Math.max(1, ...posts.map((post) => (post.source === 'PLATFORM' ? post.views ?? 0 : 0)));
  const watched = posts.some((post) => post.source === 'PLATFORM' && typeof post.avgViewPct === 'number');
  const cell = 'hidden text-right align-middle tabular-nums md:table-cell';
  return (
    <div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Clip</TableHead>
            <TableHead className="w-24 text-right sm:w-44">Views</TableHead>
            <TableHead className="hidden w-24 text-right md:table-cell">Likes</TableHead>
            <TableHead className="hidden w-24 text-right md:table-cell">Comments</TableHead>
            <TableHead className="hidden w-24 text-right md:table-cell">Shares</TableHead>
            {watched && <TableHead className="hidden w-24 text-right md:table-cell" title="How much of the clip the average viewer watched">Watched</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {(all ? posts : posts.slice(0, FIRST)).map((post, i) => {
            const counted = post.source === 'PLATFORM';
            const note = post.source === 'WAITING' ? post.metricsError ?? 'Waiting for numbers' : counted ? (post.metricsError?.includes('private') ? 'Private: nobody can watch it yet' : null) : 'Test post, not counted';
            return (
              <TableRow key={post.postId} className="group relative">
                <TableCell className="max-w-0">
                  <span className="flex items-center gap-3">
                    <span className="hidden w-5 shrink-0 text-right text-sm tabular-nums text-muted-foreground sm:block" aria-hidden>{i + 1}</span>
                    <Thumbnail src={post.thumbnailUrl} className="h-16 w-9 shrink-0 rounded object-cover" />
                    <span className="min-w-0">
                      {/* The link covers the row, so the whole row opens the clip. */}
                      <Link href={`/clips/${post.clipId}`} className="block truncate text-sm font-medium after:absolute after:inset-0 group-hover:underline focus-visible:outline-hidden focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring">
                        {post.title}
                      </Link>
                      <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                        <PlatformIcon platform={post.platform} className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">
                          {post.accountHandle}
                          {post.publishedAt && ` · ${new Date(post.publishedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`}
                        </span>
                      </span>
                      {note && <span className="mt-0.5 block truncate text-xs text-muted-foreground" title={note}>{note}</span>}
                    </span>
                  </span>
                </TableCell>
                <TableCell className="text-right align-middle">
                  <span className="text-sm font-medium tabular-nums">{counted ? show(post.views) : '–'}</span>
                  <span aria-hidden className="mt-1.5 block h-1 overflow-hidden rounded-full bg-secondary">
                    <span className="block h-full rounded-full bg-foreground/70" style={{ width: `${counted ? ((post.views ?? 0) / best) * 100 : 0}%` }} />
                  </span>
                </TableCell>
                <TableCell className={cell}>{counted ? show(post.likes) : '–'}</TableCell>
                <TableCell className={cell}>{counted ? show(post.comments) : '–'}</TableCell>
                <TableCell className={cell}>{counted ? show(post.shares) : '–'}</TableCell>
                {watched && <TableCell className={cell}>{show(counted && typeof post.avgViewPct === 'number' ? Math.round(post.avgViewPct) : null, '%')}</TableCell>}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {posts.length > FIRST && (
        <Button size="sm" variant="ghost" className="mt-3" aria-expanded={all} onClick={() => setAll((value) => !value)}>
          {all ? 'Show fewer' : `Show all ${posts.length}`}
        </Button>
      )}
    </div>
  );
}
