'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ExternalLink, RotateCcw, Send } from 'lucide-react';
import { PlatformIcon } from '@/components/ui/profile-photo';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest, type PublishPost } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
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

/** Every post to the workspace's connected accounts, with its status. Failed posts can be retried. */
export function PostList() {
  const { token, notify } = useAuth();
  const [posts, setPosts] = useState<ExtendedPublishPost[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [autopilotHours, setAutopilotHours] = useState<number | null>(null);
  const [autoPublish, setAutoPublish] = useState(false);
  const [publishingId, setPublishingId] = useState<string | null>(null);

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

  return (
    <>
      {loadState === 'error' && (
        <div role="alert" className="mb-4 flex items-center gap-3 text-sm">
          <span>Could not load your posts.</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {posts.length === 0 ? loadState === 'loading' ? (
        <p role="status" className="text-sm text-muted-foreground">Loading posts…</p>
      ) : loadState === 'ready' && (
        <div className="rounded-lg border border-dashed border-border p-12 text-center text-xs text-muted-foreground">
          No posts yet. Connect an account in Social Accounts and add a posting rule for a creator; approved clips appear here.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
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
              {posts.map((p) => (
                <tr key={p.id}>
                  <td className="p-3.5">
                    <div className="font-medium">{p.clipJob?.title ?? 'Clip'}</div>
                    {p.errorMessage && (
                      <div className="text-[11px] text-destructive mt-0.5">{p.errorMessage}</div>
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
                    ) : p.status === 'SUBMITTED' ? 'Processing on the platform' : '—'}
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
                      <Button size="sm" variant="outline" disabled={publishingId !== null} onClick={() => publishNow(p.id, p.platform === 'TIKTOK' && p.executionMode === 'LIVE_OAUTH')}>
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
