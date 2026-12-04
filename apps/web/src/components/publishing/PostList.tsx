'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, ExternalLink, RotateCcw, Send } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { PlatformIcon } from '@/components/ui/profile-photo';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest, type PublishPost } from '@/lib/saas-types';
import { humanize, friendlyError } from '@/lib/humanize';
import { usePolling } from '@/lib/use-polling';

interface ExtendedPublishPost extends PublishPost {
  idempotencyKey?: string;
}

/** Public address of a published post, for platforms whose post IDs map to one. */
function postUrl(p: ExtendedPublishPost) {
  if (!p.externalPostId || !p.status.startsWith('PUBLISHED') || p.executionMode !== 'LIVE_OAUTH') return null;
  if (p.platform === 'YOUTUBE_SHORTS') return `https://www.youtube.com/shorts/${encodeURIComponent(p.externalPostId)}`;
  if (p.platform === 'X') return `https://x.com/i/status/${encodeURIComponent(p.externalPostId)}`;
  if (p.platform === 'FACEBOOK_REELS') return `https://www.facebook.com/reel/${encodeURIComponent(p.externalPostId)}`;
  return null;
}

type PostFilter = 'all' | 'action' | 'failed' | 'published';
const FILTERS: { key: PostFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'action', label: 'Needs you' },
  { key: 'failed', label: 'Failed' },
  { key: 'published', label: 'Published' },
];
const isFailed = (p: PublishPost) => p.status === 'FAILED' || p.status === 'BLOCKED';
/** Posts with a step for a person: failed, waiting for approval, or approved and ready to publish by hand. */
const needsAction = (p: PublishPost) => isFailed(p)
  || (p.status === 'AWAITING_APPROVAL' && (!p.clipJob?.executionStatus || p.clipJob.executionStatus === 'COMPLETED'));
function matchesFilter(p: PublishPost, f: PostFilter) {
  if (f === 'action') return needsAction(p);
  if (f === 'failed') return isFailed(p);
  if (f === 'published') return p.status.startsWith('PUBLISHED');
  return true;
}

/** Every post to the workspace's connected accounts, with its status. Failed posts can be retried. */
export function PostList() {
  const { token, notify } = useAuth();
  const [posts, setPosts] = useState<ExtendedPublishPost[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [autopilotHours, setAutopilotHours] = useState<number | null>(null);
  const [autoPublish, setAutoPublish] = useState(false);
  const [publishingId, setPublishingId] = useState<string | null>(null);
  const [filter, setFilter] = useState<PostFilter>('all');

  const load = useCallback(async () => {
    if (!token) return;
    const [res, automation] = await Promise.all([
      apiRequest<ExtendedPublishPost[]>('/api/v1/publish-queue', { token }),
      apiRequest<{ autoPublishEnabled: boolean; autoApproveAfterHours: number | null }>('/api/v1/workspace/automation', { token }),
    ]);
    if (res.ok && res.json.data) setPosts(res.json.data);
    if (automation.ok && automation.json.data) {
      setAutopilotHours(automation.json.data.autoPublishEnabled ? automation.json.data.autoApproveAfterHours : null);
      setAutoPublish(automation.json.data.autoPublishEnabled);
    }
    setLoadState(res.ok && res.json.data ? 'ready' : 'error');
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  // Keep the list current while clips render or wait to post.
  usePolling(load, 15_000, posts.some((p) => ['AWAITING_APPROVAL', 'PUBLISHING', 'SUBMITTED'].includes(p.status)));

  /** What will happen next to a post that is not out yet, in plain words. */
  function nextStep(p: ExtendedPublishPost) {
    const clip = p.clipJob;
    if (p.status !== 'AWAITING_APPROVAL' || !clip) return null;
    if (clip.executionStatus && clip.executionStatus !== 'COMPLETED') return 'The clip is still being made. It posts once it is ready.';
    // Approved posts go out on their own only for accounts included in Autopilot; others wait for Publish.
    const included = autoPublish && p.socialAccount?.autoPublishApproved === true;
    if (clip.approvalStatus === 'APPROVED') return included ? 'Approved. Posting shortly.' : 'Approved. Use Publish to post it.';
    if (clip.approvalStatus === 'NEEDS_REVIEW') return 'Flagged for a quality issue, so it waits for you.';
    if (autopilotHours === null || !clip.updatedAt) return null;
    if (!included) return 'Waits for you: this account is left out of Autopilot.';
    if (autopilotHours === 0) return 'Autopilot posts it within a minute or two.';
    const at = new Date(new Date(clip.updatedAt).getTime() + autopilotHours * 3_600_000);
    return `Autopilot posts it at ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} unless you publish or reject it first.`;
  }

  async function publishNow(id: string, sendTikTokDraft = false) {
    if (!token || publishingId) return;
    setPublishingId(id);
    const res = await apiRequest<PublishPost>(`/api/v1/publish-queue/${id}/publish`, { method: 'POST', token, body: { sendTikTokDraft } });
    setPublishingId(null);
    if (res.ok) {
      await load();
      notify(res.json.data?.status === 'SUBMITTED' ? (sendTikTokDraft ? 'Draft submitted. Finish the post in your TikTok inbox.' : 'Sent. Waiting for the platform to confirm the post.') : 'Posted.', 'success');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not post this clip. Try again.', 'error');
    }
  }

  const shown = posts.filter((p) => matchesFilter(p, filter));
  const showAll = { label: 'Show all posts', onClick: () => setFilter('all') };

  return (
    <>
      {loadState === 'error' && (
        <div role="alert" className="mb-4 flex items-center gap-3 text-sm">
          <span>Could not load your posts.</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {posts.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter posts">
          {FILTERS.map((f) => {
            const active = filter === f.key;
            return (
              <Button key={f.key} size="sm" variant={active ? 'default' : 'outline'} aria-pressed={active}
                onClick={() => setFilter(f.key)} className="h-8 gap-1.5 text-[11px]">
                {f.label}
                <span className={`tabular-nums ${active ? 'opacity-80' : 'text-muted-foreground'}`}>
                  {posts.filter((p) => matchesFilter(p, f.key)).length}
                </span>
              </Button>
            );
          })}
        </div>
      )}
      {posts.length === 0 ? loadState === 'loading' ? (
        <p role="status" className="text-sm text-muted-foreground">Loading posts…</p>
      ) : loadState === 'ready' && (
        <EmptyState
          icon={Send}
          title="No posts yet"
          description="Approved clips show up here once an account is connected and a creator has a posting rule."
          action={{ label: 'Connect an account', href: '/social-accounts' }}
          secondary={{ label: 'Review clips', href: '/approvals' }}
        />
      ) : shown.length === 0 ? (
        filter === 'action' ? (
          <EmptyState compact icon={CheckCircle2} title="Nothing needs you" description="Every post is on its way or already out." action={showAll} />
        ) : filter === 'failed' ? (
          <EmptyState compact icon={CheckCircle2} title="No failed posts" description="Every post went out or is on its way." action={showAll} />
        ) : (
          <EmptyState compact icon={Send} title="No published posts yet" description="Posts show here once they are live." action={showAll}
            secondary={{ label: 'Review clips', href: '/approvals' }} />
        )
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card/60">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border text-muted-foreground">
              <tr>
                <th className="p-3.5">Clip</th>
                <th className="p-3.5">Destination</th>
                <th className="p-3.5">Status</th>
                <th className="p-3.5">Post</th>
                <th className="p-3.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {shown.map((p) => (
                <tr key={p.id}>
                  <td className="p-3.5">
                    <div className="font-medium">{p.clipJob?.title ?? 'Clip'}</div>
                    {p.errorMessage && (
                      <div className="text-[11px] text-destructive mt-0.5">{friendlyError(p.errorMessage, 'This post did not go out. Try again in a minute, or reconnect the account on Social accounts.')}</div>
                    )}
                  </td>
                  <td className="p-3.5">
                    <div>{p.socialAccount?.accountHandle}</div>
                    <div className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground">
                      <PlatformIcon platform={p.platform} /> {humanize(p.platform)}{p.executionMode !== 'LIVE_OAUTH' && ' · test account'}
                    </div>
                  </td>
                  <td className="p-3.5">
                    <Badge
                      variant={
                        p.status.startsWith('PUBLISHED')
                          ? 'default'
                          : p.status === 'FAILED' || p.status === 'BLOCKED'
                            ? 'destructive'
                            : 'outline'
                      }
                    >
                      {p.status === 'AWAITING_APPROVAL' && p.clipJob?.executionStatus && p.clipJob.executionStatus !== 'COMPLETED'
                        ? 'Making clip' : humanize(p.status)}
                    </Badge>
                    {nextStep(p) && <div className="mt-1 max-w-[16rem] text-[11px] text-muted-foreground">{nextStep(p)}</div>}
                  </td>
                  <td className="p-3.5 text-[11px] text-muted-foreground">
                    {postUrl(p) ? (
                      <a href={postUrl(p)!} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
                        View post <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    ) : p.status === 'SUBMITTED' ? 'The platform is still finishing it' : '—'}
                  </td>
                  <td className="p-3.5 text-right">
                    {p.status === 'AWAITING_APPROVAL' && p.clipJob?.approvalStatus !== undefined && p.clipJob.approvalStatus !== 'APPROVED' && (
                      <Button size="sm" variant="outline" asChild><Link href="/approvals">Approve first</Link></Button>
                    )}
                    {p.status === 'AWAITING_APPROVAL' && (p.clipJob?.approvalStatus === undefined || p.clipJob.approvalStatus === 'APPROVED')
                      && (!p.clipJob?.executionStatus || p.clipJob.executionStatus === 'COMPLETED') && (
                      <Button size="sm" disabled={publishingId !== null} onClick={() => publishNow(p.id, p.platform === 'TIKTOK' && p.executionMode === 'LIVE_OAUTH')}>
                        <Send className="mr-1.5 h-3 w-3" /> {p.platform === 'TIKTOK' && p.executionMode === 'LIVE_OAUTH' ? 'Send to TikTok inbox' : 'Publish'}
                      </Button>
                    )}
                    {p.status === 'FAILED' && (
                      <Button size="sm" disabled={publishingId !== null} onClick={() => publishNow(p.id, p.platform === 'TIKTOK' && p.executionMode === 'LIVE_OAUTH')}>
                        <RotateCcw className="mr-1.5 h-3 w-3" /> Try again
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
