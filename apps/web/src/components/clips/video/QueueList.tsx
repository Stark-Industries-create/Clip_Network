'use client';

import React from 'react';
import { ChevronDown, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PlatformIcon } from '@/components/ui/profile-photo';
import { accountsWord, beingMade, flowState, FLOW_WORD, openPosts, postWhen, type VideoClip } from '@/lib/video-flow';
import { cn } from '@/lib/utils';
import { PreviewTile } from './MomentRows';

/** A moment someone just picked, shown before the server has answered. */
export type Starting = { id: string; title: string; durationSec: number };

/**
 * Everything that goes on by itself: clips being made and posts with a time. Each row has one button that takes it
 * back: Cancel while it waits, Stop while it is made, Cancel posts once it only has to go out.
 */
export function QueueList({ starting, clips, selected, busy, canStop, canCancelPosts, thumbnailUrl, onPick, onStop, onCancelPosts }: {
  starting: Starting[];
  clips: VideoClip[];
  selected: string | null;
  /** Clip and post ids with a request on its way. */
  busy: ReadonlySet<string>;
  canStop: boolean;
  canCancelPosts: boolean;
  thumbnailUrl: string | null;
  onPick: (clip: VideoClip) => void;
  onStop: (clip: VideoClip) => void;
  onCancelPosts: (clip: VideoClip, postIds: string[]) => void;
}) {
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border surface">
      {starting.map((moment) => (
        <li key={moment.id} className="flex items-center gap-3 p-3">
          <PreviewTile src={thumbnailUrl} seconds={moment.durationSec} playing={false} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{moment.title}</span>
            <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 aria-hidden className="h-3 w-3 animate-spin motion-reduce:animate-none" /> Starting…</span>
          </span>
        </li>
      ))}
      {clips.map((clip) => {
        const state = flowState(clip);
        const posts = openPosts(clip);
        const stoppable = canStop && beingMade(clip);
        const made = clip.executionStatus === 'COMPLETED';
        const times = [...new Set(posts.map((post) => postWhen(post, made)))];
        const working = busy.has(clip.id);
        return (
          <li key={clip.id} className={cn('p-3', selected === clip.id && 'bg-secondary/60')}>
            <div className="flex items-center gap-3">
              <button type="button" onClick={() => onPick(clip)} aria-current={selected === clip.id || undefined}
                className="group flex min-w-0 flex-1 items-center gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <PreviewTile src={clip.thumbnailUrl ?? thumbnailUrl} seconds={clip.durationSec} playing={false} tall={Boolean(clip.thumbnailUrl)} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{clip.title}</span>
                  <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                    {['making', 'posting', 'checking'].includes(state) && <Loader2 aria-hidden className="h-3 w-3 animate-spin motion-reduce:animate-none" />}
                    <span>{FLOW_WORD[state]}{posts.length > 0 && made && times.length === 1 ? ` · ${times[0]}` : ''}</span>
                  </span>
                </span>
              </button>
              {stoppable ? (
                <Button variant="outline" disabled={working} onClick={() => onStop(clip)} aria-label={`${state === 'making' ? 'Stop' : 'Cancel'} ${clip.title}`}>
                  {working ? 'Stopping…' : state === 'making' ? 'Stop' : 'Cancel'}
                </Button>
              ) : posts.length > 0 && canCancelPosts ? (
                <Button variant="outline" disabled={working} onClick={() => onCancelPosts(clip, posts.map((post) => post.id))}
                  aria-label={`Cancel ${posts.length === 1 ? 'the post' : 'all posts'} of ${clip.title}`}>
                  {working ? 'Cancelling…' : posts.length === 1 ? 'Cancel post' : 'Cancel posts'}
                </Button>
              ) : null}
            </div>
            {posts.length > 0 && (
              <details className="group/posts mt-2">
                <summary className="flex min-h-6 cursor-pointer list-none items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                  <ChevronDown aria-hidden className="h-3.5 w-3.5 -rotate-90 transition-transform group-open/posts:rotate-0 motion-reduce:transition-none" />
                  Posts to {accountsWord(posts.length)}{!made && times.length === 1 ? ` · ${times[0]}` : ''}
                </summary>
                <ul className="mt-1 space-y-0.5 pl-5">
                  {posts.map((post) => (
                    <li key={post.id} className="flex min-h-8 items-center gap-2 text-xs">
                      <PlatformIcon platform={post.platform} className="h-3.5 w-3.5 shrink-0" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{post.accountHandle}{times.length > 1 && <span className="text-muted-foreground"> · {postWhen(post, made)}</span>}</span>
                        {post.errorMessage && <span className="block text-muted-foreground">{post.errorMessage}</span>}
                      </span>
                      {canCancelPosts && posts.length > 1 && (
                        <Button size="sm" variant="ghost" disabled={working || busy.has(post.id)} onClick={() => onCancelPosts(clip, [post.id])}
                          aria-label={`Cancel the post to ${post.accountHandle}`}>Cancel</Button>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </li>
        );
      })}
    </ul>
  );
}
