'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Panel } from '@/components/ui/section';
import { PlatformIcon } from '@/components/ui/profile-photo';
import { EDITABLE_POST_STATUSES, PostEditor } from '@/components/publishing/PostEditor';
import { inboxPost, signedOut, type DetailClip, type DetailPost } from '@/lib/clip-page';
import { friendlyError, humanize } from '@/lib/humanize';
import { postWhen } from '@/lib/video-flow';
import { cn } from '@/lib/utils';

/** What happens to one post, in plain words. */
function postWord(post: DetailPost, clip: DetailClip): string {
  const at = { scheduledFor: post.scheduledFor ?? null };
  if (post.heldBy) return `On ${post.heldBy}, goes live ${postWhen(at, true)}`;
  switch (post.status) {
    case 'SCHEDULED': return postWhen(at, clip.executionStatus === 'COMPLETED');
    case 'PUBLISHING': return 'Going out now';
    case 'SUBMITTED': return 'Sent';
    case 'PUBLISHED_SANDBOX': return 'Test post';
    case 'PUBLISHED': case 'PUBLISHED_LIVE': return 'Posted';
    case 'FAILED': return 'Did not go out';
    case 'BLOCKED': return 'Will not go out';
    case 'CANCELLED': return 'Cancelled';
    default:
      if (clip.approvalStatus === 'APPROVED') return inboxPost(post) ? 'Ready for your TikTok inbox' : 'Ready to post';
      return post.scheduledFor ? `When approved, ${new Date(post.scheduledFor).toLocaleString()}` : 'When approved';
  }
}

/** Public address of a post, for the platforms whose post ids map to one. */
function postUrl(post: DetailPost) {
  if (!post.externalPostId || !post.status.startsWith('PUBLISHED') || post.executionMode !== 'LIVE_OAUTH') return null;
  const id = encodeURIComponent(post.externalPostId);
  if (post.platform === 'YOUTUBE_SHORTS') return `https://www.youtube.com/shorts/${id}`;
  if (post.platform === 'X') return `https://x.com/i/status/${id}`;
  if (post.platform === 'FACEBOOK_REELS') return `https://www.facebook.com/reel/${id}`;
  return null;
}

/** To the accounts page, which brings the person back to this clip once they have signed in. */
export function SignInAgain({ clipId, className = 'h-10', variant = 'outline' }: { clipId: string; className?: string; variant?: 'default' | 'outline' }) {
  return (
    <Button variant={variant} className={className} asChild>
      <Link href="/social-accounts" onClick={() => {
        try { window.sessionStorage.setItem('clipnetwork.afterConnect', `/clips/${clipId}#where-it-posts`); } catch { /* optional */ }
      }}>Sign in again</Link>
    </Button>
  );
}

/** Every account this clip goes to, with its own title and hashtags, and when it goes out. */
export function WhereItPosts({ clip, canSchedule, canConnect, onAdd, onSaved }: {
  clip: DetailClip;
  /** Can sign accounts in; off while the main button does that. */
  canConnect: boolean;
  canSchedule: boolean;
  /** Opens the account window; left out while the main button does that. */
  onAdd?: (() => void) | undefined;
  onSaved: () => Promise<void> | void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const rules = clip.ruleAccounts ?? [];
  const count = clip.publishPosts.length + rules.length;
  return (
    <Panel id="where-it-posts" title="Where it posts" count={count || undefined} bodyClassName={count ? 'p-0' : ''}
      action={onAdd && <Button variant="outline" className="h-10" onClick={onAdd}>{count ? 'Add accounts' : 'Choose accounts'}</Button>}>
      {count === 0 ? (
        <p className="text-sm text-muted-foreground">{canSchedule ? 'No accounts yet. You choose them when you post.' : 'No accounts yet.'}</p>
      ) : (
        <ul className="divide-y divide-border">
          {clip.publishPosts.map((post) => {
            const url = postUrl(post);
            const editable = canSchedule && EDITABLE_POST_STATUSES.includes(post.status) && !post.externalPostId;
            const open = editable && editing === post.id;
            const bad = post.status === 'FAILED' || post.status === 'BLOCKED';
            const handle = post.socialAccount?.accountHandle ?? humanize(post.platform);
            return (
              <li key={post.id} className="space-y-1.5 px-5 py-3">
                <div className="flex items-center gap-2.5">
                  <PlatformIcon platform={post.platform} className="h-4 w-4 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{handle}</p>
                    <p className={cn('text-xs', bad ? 'text-destructive' : 'text-muted-foreground')}>
                      {postWord(post, clip)}{post.executionMode && post.executionMode !== 'LIVE_OAUTH' && post.status !== 'PUBLISHED_SANDBOX' && ' · test account'}
                    </p>
                  </div>
                  {canConnect && signedOut(post) && ['FAILED', 'AWAITING_APPROVAL', 'SCHEDULED'].includes(post.status) && <SignInAgain clipId={clip.id} />}
                  {url && <Button variant="outline" className="h-10" asChild><a href={url} target="_blank" rel="noreferrer">View post</a></Button>}
                  {editable && (
                    <Button variant="ghost" className="h-10" aria-expanded={open} aria-label={`${open ? 'Close' : 'Change'} the post to ${handle}`}
                      onClick={() => setEditing(open ? null : post.id)}>{open ? 'Close' : 'Change'}</Button>
                  )}
                </div>
                {post.errorMessage && post.status !== 'CANCELLED' && (
                  <p className="text-xs text-warning [overflow-wrap:anywhere]">{friendlyError(post.errorMessage, 'This post did not go out. Try again in a minute, or reconnect the account on Social accounts.')}</p>
                )}
                {open ? (
                  <div className="pt-1">
                    <PostEditor post={post} canSchedule={canSchedule} onSaved={async () => { setEditing(null); await onSaved(); }} />
                  </div>
                ) : post.captionText && (
                  <p className="line-clamp-3 whitespace-pre-wrap text-xs text-muted-foreground [overflow-wrap:anywhere]">{post.captionText}</p>
                )}
              </li>
            );
          })}
          {rules.map((account) => (
            <li key={account.id} className="flex items-center gap-2.5 px-5 py-3">
              <PlatformIcon platform={account.platform} className="h-4 w-4 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{account.accountHandle}</p>
                {account.problem ? <p className="text-xs text-warning">{account.problem}</p>
                  : <p className="text-xs text-muted-foreground">When approved, by this creator&apos;s posting rule. Title and hashtags are added then.</p>}
              </div>
              {account.signedOut && canConnect && <SignInAgain clipId={clip.id} />}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
