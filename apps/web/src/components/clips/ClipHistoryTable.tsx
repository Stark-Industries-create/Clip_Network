'use client';

import React from 'react';
import Link from 'next/link';
import { PlatformIcon } from '@/components/ui/profile-photo';
import { type ClipListItem } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { awaitingApproval, postState } from '@/lib/clip-stages';
import { shortWhen } from './library/ClipTile';

const made = (iso: string | undefined) => {
  if (!iso) return '';
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : at.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};

/** The review state in the library's words: To review for the queue, otherwise the stored decision. */
const reviewWord = (clip: ClipListItem) => (clip.archivedAt ? 'Archived' : awaitingApproval(clip) ? 'To review' : humanize(clip.approvalStatus));

/** Where the clip went (logos) and when: the last time it went out, or when the next scheduled post goes. */
function PostedTo({ clip }: { clip: ClipListItem }) {
  const posts = postState(clip.publishPosts);
  if (!posts.platforms.length) return <span className="text-muted-foreground">Not posted</span>;
  const last = (clip.publishPosts ?? []).map((p) => p.publishedAt).filter((v): v is string => Boolean(v)).sort().pop();
  const when = last ? made(last) : posts.nextScheduledFor ? shortWhen(posts.nextScheduledFor) : '';
  return (
    <span className="flex items-center gap-2">
      <span className="flex items-center gap-1" aria-label={posts.platforms.map((p) => humanize(p.platform)).join(', ')}>
        {posts.platforms.map((p) => <PlatformIcon key={p.platform} platform={p.platform} className={p.scheduled ? 'h-3 w-3 opacity-50' : 'h-3 w-3'} />)}
      </span>
      {when && <span className="font-mono text-muted-foreground">{when}</span>}
    </span>
  );
}

/**
 * Every clip in the library's current filter and search as a table: who made it, when, its review state, where it
 * was posted, its score and its brand check. The library's own search box drives it (a pasted id still finds a clip).
 */
export function ClipHistoryTable({ clips }: { clips: ClipListItem[] }) {
  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full text-left text-[13px]">
        <thead className="border-b border-border text-muted-foreground">
          <tr>
            <th className="p-3 font-medium">Clip</th>
            <th className="p-3 font-medium">Creator</th>
            <th className="p-3 font-medium">Made</th>
            <th className="p-3 font-medium">Review</th>
            <th className="p-3 font-medium">Posted to</th>
            <th className="p-3 font-medium">Score</th>
            <th className="p-3 font-medium">Brand check</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {clips.map((c) => {
            const score = c.highlight ? Math.round(c.highlight.totalScore) : null;
            return (
              <tr key={c.id} className="hover:bg-secondary/30">
                <td className="max-w-[18rem] p-3 font-medium">
                  <Link href={`/clips/${c.id}`} className="block truncate hover:underline" title={c.title}>{c.title}</Link>
                </td>
                <td className="p-3 text-muted-foreground">{c.creator?.displayName ?? 'Unknown'}</td>
                <td className="whitespace-nowrap p-3 font-mono text-muted-foreground">{made(c.createdAt)}</td>
                <td className="whitespace-nowrap p-3">{reviewWord(c)}</td>
                <td className="whitespace-nowrap p-3"><PostedTo clip={c} /></td>
                <td className="p-3 font-mono tabular-nums">{score ?? 'None'}</td>
                <td className="whitespace-nowrap p-3 font-mono">
                  {c.compliancePassed === false ? <span className="text-destructive">Failed, {c.complianceScore}/100</span> : `${c.complianceScore}/100`}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
