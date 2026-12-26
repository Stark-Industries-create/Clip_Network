import React from 'react';
import Link from 'next/link';
import { PlatformIcon, Thumbnail } from '@/components/ui/profile-photo';
import { compactNumber } from '@/lib/chart-colors';
import { usualText, type Usual } from '@/lib/analytics-range';

export interface RecentPost {
  postId: string; clipId: string; title: string; platform: string; accountHandle: string;
  publishedAt: string | null; views: number | null; thumbnailUrl?: string | null; usual: Usual | null; private?: boolean;
}

/** Beside the chart: the newest clips, each against what its account usually gets at the same age, and how long people watch. */
export function RecentPosts({ posts, watchedPct, holdPct }: { posts: readonly RecentPost[]; watchedPct: number | null; holdPct: number | null }) {
  const watching = [
    { name: 'Still watching after 3 seconds', value: holdPct }, { name: 'Average share watched', value: watchedPct },
  ].filter((row): row is { name: string; value: number } => row.value !== null);
  return (
    <aside aria-labelledby="recent-title" className="flex flex-col rounded-xl border border-border bg-card">
      <h2 id="recent-title" className="px-5 pt-4 font-display text-[15px] font-semibold leading-6">Latest clips</h2>
      <ul className="flex-1 px-2 py-2">
        {posts.map((post) => (
          <li key={post.postId}>
            <Link href={`/clips/${post.clipId}`} className="flex items-center gap-3 rounded-md px-3 py-2.5 transition-colors hover:bg-secondary/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none">
              <Thumbnail src={post.thumbnailUrl} className="h-16 w-9 shrink-0 rounded object-cover" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{post.title}</span>
                <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                  <PlatformIcon platform={post.platform} className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate tabular-nums">
                    {post.views === null ? 'Views not reported' : `${compactNumber(post.views)} ${post.views === 1 ? 'view' : 'views'}`}
                    {post.publishedAt && ` · ${new Date(post.publishedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`}
                  </span>
                </span>
                {post.private && <span className="mt-0.5 block text-xs text-warning">Private, so nobody can watch it</span>}
                {post.usual && (
                  <span className="mt-0.5 block text-xs text-foreground/90"
                    title={`${post.usual.views.toLocaleString()} views in that time. Your last ${post.usual.comparedWith} posts there usually had ${post.usual.usualViews.toLocaleString()}.`}>
                    {usualText(post.usual)}
                  </span>
                )}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {watching.length > 0 && (
        <dl className="space-y-2 border-t border-border px-5 py-4 text-sm">
          {watching.map((row) => (
            <div key={row.name} className="flex items-baseline justify-between gap-3">
              <dt className="text-muted-foreground">{row.name}</dt>
              <dd className="font-medium tabular-nums">{Math.round(row.value)}%</dd>
            </div>
          ))}
        </dl>
      )}
    </aside>
  );
}
