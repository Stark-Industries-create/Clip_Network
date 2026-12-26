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
import { useConfirm } from '@/components/ui/dialog';
import { refreshEvery, SLOW_MS } from '@/lib/calendar-refresh';
import { maybeLive } from '@/lib/clip-page';
import { usePolling } from '@/lib/use-polling';
import { publishNow } from './publish-now';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import { LoadError } from '@/components/ui/alert';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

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

/**
 * Every post to the workspace's connected accounts, with its status. Failed posts can be retried. `onOwnAction` says
 * when the list shows a main button of its own (it is empty), so the page around it can step back.
 */
const PAGE = 25;

export function PostList({ onOwnAction }: { onOwnAction?: (shows: boolean) => void } = {}) {
  const { token, notify, permissions } = useAuth();
  // Sending a post now is for members and up, the only roles that can both schedule and edit.
  const canPublish = permissions.includes('post.schedule') && permissions.includes('clip.edit');
  const [posts, setPosts] = useState<ExtendedPublishPost[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [autopilotHours, setAutopilotHours] = useState<number | null>(null);
  const [autoPublish, setAutoPublish] = useState(false);
  const [publishingId, setPublishingId] = useState<string | null>(null);
  const [filter, setFilter] = useState<PostFilter>('all');
  // Posts come in pages of 25, so a long history stays a short, quick list until someone asks for more.
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => { setLimit(PAGE); }, [filter]);
  const { confirm, dialog } = useConfirm();

  const load = useCallback(async () => {
    if (!token) return;
    const [res, automation] = await Promise.all([
      apiRequest<ExtendedPublishPost[]>('/api/v1/publish-queue?view=list', { token }),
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

  // Keep the list current while clips render or wait to post, closely around the time one goes out.
  const every = refreshEvery(posts.map((p) => ({ status: p.status, scheduledFor: p.scheduledFor ?? null })));
  usePolling(load, Math.min(every ?? SLOW_MS, 15_000), every !== null);

  /** What will happen next to a post that is not out yet, in plain words. */
  function nextStep(p: ExtendedPublishPost) {
    const clip = p.clipJob;
    if (p.status !== 'AWAITING_APPROVAL' || !clip) return null;
    if (clip.executionStatus && clip.executionStatus !== 'COMPLETED') return clip.approvalStatus === 'APPROVED' || clip.approvalStatus === undefined
      ? 'The clip is still being made. It posts once it is ready.' : 'The clip is still being made. You can approve it once it is ready.';
    // Approved posts go out on their own only for accounts included in Autopilot; others wait for Publish.
    const included = autoPublish && p.socialAccount?.autoPublishApproved === true;
    if (clip.approvalStatus === 'APPROVED') return included ? 'Approved. Posting shortly.' : 'Approved. Use Publish to post it.';
    if (clip.approvalStatus === 'NEEDS_REVIEW') return 'Flagged for a quality issue, so it waits for you.';
    if (autopilotHours === null || !clip.updatedAt) return null;
    if (!included) return 'Waits for you. This account is left out of Autopilot.';
    if (autopilotHours === 0) return 'Autopilot posts it within a minute or two.';
    const at = new Date(new Date(clip.updatedAt).getTime() + autopilotHours * 3_600_000);
    return `Autopilot posts it at ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} unless you publish or reject it first.`;
  }

  async function send(p: ExtendedPublishPost) {
    if (!token || publishingId) return;
    if (maybeLive(p) && !await confirm({
      title: `Post again to ${p.socialAccount?.accountHandle ?? humanize(p.platform)}?`,
      description: `It may already be live on ${p.socialAccount?.accountHandle ?? humanize(p.platform)}. Check the account first so it doesn't post twice.`,
      confirmLabel: 'Post again',
    })) return;
    setPublishingId(p.id);
    const result = await publishNow(token, p);
    notify(result.message, result.ok ? 'success' : 'error');
    await load();
    setPublishingId(null);
  }

  const shown = posts.filter((p) => matchesFilter(p, filter));
  const ownAction = loadState !== 'loading' && shown.length === 0 && (posts.length > 0 || loadState === 'ready');
  useEffect(() => { onOwnAction?.(ownAction); }, [onOwnAction, ownAction]);
  const showAll = { label: 'Show all', onClick: () => setFilter('all') };

  return (
    <>
      {dialog}
      {loadState === 'error' && (
        <LoadError className="mb-4" message="Could not load your posts." onRetry={() => void load()} />
      )}
      {posts.length > 0 && (
        <ToggleGroup className="mb-3" aria-label="Filter posts" value={filter} onValueChange={(v) => setFilter(v as PostFilter)}>
          {FILTERS.map((f) => {
            const active = filter === f.key;
            return (
              <ToggleGroupItem key={f.key} value={f.key} className="h-8 gap-1.5 text-xs">
                {f.label}
                <span className={`tabular-nums ${active ? 'opacity-80' : 'text-muted-foreground'}`}>
                  {posts.filter((p) => matchesFilter(p, f.key)).length}
                </span>
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
      )}
      {posts.length === 0 ? loadState === 'loading' ? (
        <p role="status" className="text-sm text-muted-foreground">Loading posts…</p>
      ) : loadState === 'ready' && (
        <EmptyState
          icon={Send}
          title="No posts yet"
          description="Approved clips post here once an account is connected."
          action={{ label: 'Connect an account', href: '/social-accounts' }}
        />
      ) : shown.length === 0 ? (
        filter === 'action' ? (
          <EmptyState compact icon={CheckCircle2} title="Nothing needs you" description="Every post is on its way or already out." action={showAll} />
        ) : filter === 'failed' ? (
          <EmptyState compact icon={CheckCircle2} title="No failed posts" description="Every post went out or is on its way." action={showAll} />
        ) : (
          <EmptyState compact icon={Send} title="No published posts yet" description="Posts show here once they are live." action={showAll} />
        )
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border surface">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Clip</TableHead>
                <TableHead>Destination</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Post</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.slice(0, limit).map((p) => (
                <TableRow key={p.id}>
                  <TableCell>
                    <div className="font-medium">{p.clipJob?.title ?? 'Clip'}</div>
                    {p.errorMessage && publishingId !== p.id && (
                      <div className="text-xs text-destructive mt-0.5">{friendlyError(p.errorMessage, 'This post did not go out. Try again, or reconnect the account in Social accounts.')}</div>
                    )}
                  </TableCell>
                  <TableCell>
                    <div>{p.socialAccount?.accountHandle}</div>
                    <div className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                      <PlatformIcon platform={p.platform} /> {humanize(p.platform)}{p.executionMode !== 'LIVE_OAUTH' && ' · test account'}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        p.status.startsWith('PUBLISHED')
                          ? 'default'
                          : isFailed(p) && publishingId !== p.id
                            ? 'destructive'
                            : 'outline'
                      }
                    >
                      {publishingId === p.id ? 'Posting' : p.status === 'AWAITING_APPROVAL' && p.clipJob?.executionStatus && p.clipJob.executionStatus !== 'COMPLETED'
                        ? 'Making clip' : humanize(p.status)}
                    </Badge>
                    {nextStep(p) && <div className="mt-1 max-w-[16rem] text-xs text-muted-foreground">{nextStep(p)}</div>}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {postUrl(p) ? (
                      <a href={postUrl(p)!} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
                        View post <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    ) : p.status === 'SUBMITTED' ? 'The platform is still finishing it' : null}
                  </TableCell>
                  <TableCell className="text-right">
                    {p.status === 'AWAITING_APPROVAL' && p.clipJob?.approvalStatus !== undefined && p.clipJob.approvalStatus !== 'APPROVED'
                      && (!p.clipJob.executionStatus || p.clipJob.executionStatus === 'COMPLETED') && (
                      <Button size="sm" variant="outline" asChild><Link href="/approvals">Approve first</Link></Button>
                    )}
                    {/* Outlined: with a lime button on every row, none of them would stand out. */}
                    {canPublish && p.status === 'AWAITING_APPROVAL' && (p.clipJob?.approvalStatus === undefined || p.clipJob.approvalStatus === 'APPROVED')
                      && (!p.clipJob?.executionStatus || p.clipJob.executionStatus === 'COMPLETED') && (
                      <Button variant="outline" disabled={publishingId !== null} onClick={() => void send(p)}>
                        <Send className="h-3.5 w-3.5" aria-hidden="true" /> {publishingId === p.id ? 'Posting…' : p.platform === 'TIKTOK' && p.executionMode === 'LIVE_OAUTH' ? 'Send to TikTok inbox' : 'Publish'}
                      </Button>
                    )}
                    {canPublish && p.status === 'FAILED' && (
                      <Button variant="outline" disabled={publishingId !== null} onClick={() => void send(p)}>
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> {publishingId === p.id ? 'Posting…' : 'Try again'}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {shown.length > limit && (
            <div className="flex items-center justify-between gap-3 border-t border-border p-3 text-xs text-muted-foreground">
              <span className="tabular-nums">Showing {limit} of {shown.length}</span>
              <Button size="sm" variant="outline" onClick={() => setLimit((n) => n + PAGE)}>
                Show {Math.min(PAGE, shown.length - limit)} more
              </Button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
