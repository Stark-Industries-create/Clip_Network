'use client';

import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { PlatformIcon } from '@/components/ui/profile-photo';
import { PreviewTile } from '@/components/clips/video/MomentRows';
import { Section } from '@/components/ui/section';
import { accountsWord, postWhen } from '@/lib/video-flow';
import type { GoingOut } from '@/lib/home-turn';

const SHOWN = 3;

/** The clips that go out next by themselves, each with one button that takes its posts back. */
export function GoingOutList({ rows, busy, canCancel, onCancel }: {
  rows: GoingOut[];
  /** Clip ids with a request on its way. */
  busy: ReadonlySet<string>;
  canCancel: boolean;
  onCancel: (row: GoingOut) => void;
}) {
  if (!rows.length) return null;
  return (
    <Section title="Going out next" count={rows.length}
      action={<Link href="/calendar" className="text-xs text-muted-foreground hover:text-foreground hover:underline">{rows.length > SHOWN ? `See all ${rows.length}` : 'Calendar'}</Link>}>
      <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border surface">
        {rows.slice(0, SHOWN).map((row) => {
          const open = row.posts.filter((post) => post.status === 'SCHEDULED');
          const made = row.clip.executionStatus === 'COMPLETED';
          const soonest = [...open].sort((a, b) => new Date(a.scheduledFor ?? 0).getTime() - new Date(b.scheduledFor ?? 0).getTime())[0];
          return (
            <li key={row.clip.id} className="flex items-center gap-3 p-3">
              <Link href={`/clips/${row.clip.id}`} className="group flex min-w-0 flex-1 items-center gap-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <PreviewTile src={row.clip.thumbnailUrl} seconds={row.clip.durationSec} playing={false} tall={Boolean(row.clip.thumbnailUrl)} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{row.clip.title}</span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                    <span>{soonest ? postWhen(soonest, made) : 'Going out now'}</span>
                    <span className="inline-flex items-center gap-1">
                      {[...new Set(row.posts.map((post) => post.platform))].map((platform) => <PlatformIcon key={platform} platform={platform} className="h-3.5 w-3.5" />)}
                      {accountsWord(row.posts.length)}
                    </span>
                  </span>
                </span>
              </Link>
              {canCancel && open.length > 0 && (
                <Button variant="outline" disabled={busy.has(row.clip.id)} onClick={() => onCancel(row)}
                  aria-label={`Cancel ${open.length === 1 ? 'the post' : 'all posts'} of ${row.clip.title}`}>
                  {busy.has(row.clip.id) ? 'Cancelling…' : open.length === 1 ? 'Cancel post' : 'Cancel posts'}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
