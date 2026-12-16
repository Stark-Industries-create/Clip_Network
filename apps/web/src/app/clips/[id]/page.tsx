'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Archive, ArchiveRestore, Loader2, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { API_BASE, apiRequest, type ClipJob, type ClipListItem, type ClipSummary, type PublishPost } from '@/lib/saas-types';
import { usePolling } from '@/lib/use-polling';
import { playerStyle } from '@/lib/formats';
import { humanize, friendlyError, looksTechnical } from '@/lib/humanize';
import { BrandCheckPanel } from '@/components/campaigns/BrandCheckPanel';
import { ClipEditor } from '@/components/clips/ClipEditor';
import { ReviewPanel, type Decision } from '@/components/clips/ReviewPanel';
import { VersionHistory, type ClipVersionRow } from '@/components/clips/VersionHistory';
import { PostEditor } from '@/components/publishing/PostEditor';
import { PostClipDialog } from '@/components/clips/PostClipDialog';
import { CaptionChoicesPanel } from '@/components/clips/CaptionChoicesPanel';
import { EditStylePanel } from '@/components/clips/EditStylePanel';
import { EditCheckPanel } from '@/components/clips/EditCheckPanel';
import { readStoryBeats } from '@/components/clips/story-beats';
import { readViralScore } from '@/components/clips/viral-score';
import { readRetentionRisk } from '@/components/clips/retention-risk';
import { readCheckFixes, type EditCheck } from '@/components/clips/edit-check';
import { ClipPreviewActions, recordClipEvent } from '@/components/clips/ClipPreviewActions';
import { HIGHLIGHT_CATEGORY_LABELS, SCORE_DIMENSION_LABELS, SCORE_DIMENSIONS } from '@/lib/scoring';
import { grade, headlines, scoreTone } from '@/lib/clip-scores';
import { cn } from '@/lib/utils';
import { Skeleton, SkeletonLines, SkeletonRegion } from '@/components/ui/skeleton';
import { workspaceHeader } from '@/lib/active-workspace';
import { PageStack, Panel } from '@/components/ui/section';
import { ShareLinkPanel } from '@/components/share/ShareLinkPanel';

interface ClipDetail extends ClipJob {
  /** Why the clip could not be made, when it failed. */
  errorMessage?: string | null;
  assScript: string;
  transcript: string;
  automationSourceKey?: string | null;
  /** Set while the public share link (/c/<token>) is on. */
  shareToken?: string | null;
  sfxCues: Array<{ presetId?: string; atSec?: number }>;
  publishPosts: PublishPost[];
  /** Editorial checks from the last render's edit plan; null for clips rendered before they existed. */
  editReview?: EditCheck[] | null;
  retentionRisk?: unknown;
  storyBeats?: unknown;
  checkFixes?: unknown;
  /** Advisory viral potential of the version shown now; null until rendered. */
  viralScore?: unknown;
  /** Why an automatic clip's moment was picked. */
  highlight?: {
    category: string; totalScore: number; rankedBy: string; reason: string | null; scores: Record<string, number>;
    /** Why each headline grade is what it is (hook, flow, value, trend, flowCheck). */
    reasons?: Record<string, string>;
  } | null;
}

interface MediaUrlInfo {
  storageMode: string;
  objectKey: string;
  signedUrl: string | null;
}

export default function ClipReviewStudioPage() {
  const { id } = useParams<{ id: string }>();
  const { token, notify, permissions } = useAuth();
  const [clip, setClip] = useState<ClipDetail | null>(null);
  const [versions, setVersions] = useState<ClipVersionRow[]>([]);
  const [mediaInfo, setMediaInfo] = useState<MediaUrlInfo | null>(null);
  const playerRef = useRef<HTMLVideoElement>(null);
  // A time in the edit check jumps the player there and brings it into view.
  const seekPlayer = useCallback((sec: number) => {
    const player = playerRef.current;
    if (!player) return;
    player.currentTime = sec;
    player.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    player.focus({ preventScroll: true });
  }, []);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mediaError, setMediaError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [posting, setPosting] = useState(false);
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [captionTrack, setCaptionTrack] = useState<{ url: string; lang: string } | null>(null);

  // Load the captions as a text track. The request needs the user's token, so the file is fetched
  // here and handed to the player as a same-origin blob URL.
  const signedUrl = mediaInfo?.signedUrl;
  useEffect(() => {
    if (!token || !id || !signedUrl) return;
    let url: string | null = null;
    let active = true;
    void fetch(`${API_BASE}/api/v1/clips/${id}/captions.vtt`, { credentials: 'include', headers: workspaceHeader() })
      .then(async (res) => {
        if (!active || !res.ok) return;
        const lang = res.headers.get('X-Caption-Language') ?? 'und';
        url = URL.createObjectURL(new Blob([await res.text()], { type: 'text/vtt' }));
        if (active) setCaptionTrack({ url, lang });
      })
      .catch(() => {});
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
      setCaptionTrack(null);
    };
  }, [token, id, signedUrl]);

  const CLIP_MISSING = 'This clip no longer exists. It may have been deleted.';
  const load = useCallback(async () => {
    if (!token || !id) return;
    const [cRes, mRes, vRes] = await Promise.all([
      apiRequest<ClipDetail>(`/api/v1/clips/${id}`, { token }),
      apiRequest<MediaUrlInfo>(`/api/v1/clips/${id}/media-url`, { token }),
      apiRequest<{ versions: ClipVersionRow[] }>(`/api/v1/clips/${id}/versions`, { token }),
    ]);
    if (cRes.ok && cRes.json.data) setClip(cRes.json.data);
    if (vRes.ok && vRes.json.data) setVersions(vRes.json.data.versions);
    if (mRes.ok && mRes.json.data) setMediaInfo(mRes.json.data);
    setLoadError(cRes.ok && cRes.json.data ? null : (
      cRes.status === 404 ? CLIP_MISSING : 'Could not load this clip. Check your connection and try again.'
    ));
    setMediaError(!mRes.ok || !mRes.json.data);
  }, [token, id]);

  useEffect(() => {
    void load();
  }, [load]);

  const versionPending = versions.some((v) => v.version > 1 && (v.renderStatus === 'QUEUED' || v.renderStatus === 'RUNNING'));
  const processing = clip?.executionStatus === 'QUEUED' || clip?.executionStatus === 'RUNNING' || versionPending;
  usePolling(load, 3000, processing);
  const notMadeYet = clip?.executionStatus === 'PENDING' || clip?.executionStatus === 'QUEUED' || clip?.executionStatus === 'RUNNING';

  /** The next clip still waiting for a decision, so a review ends on a way forward instead of a dead end. */
  async function nextWaiting() {
    if (!token) return null;
    // The first two clips of the review queue (one may be this clip) and the queue's size, instead of every clip.
    const [res, summaryRes] = await Promise.all([
      apiRequest<ClipListItem[]>('/api/v1/clips?view=list&queue=review&limit=2', { token }),
      apiRequest<ClipSummary>('/api/v1/clips/summary', { token }),
    ]);
    const head = res.ok ? res.json.data ?? [] : [];
    const next = head.find((c) => c.id !== id);
    if (!next) return null;
    // The count leaves this clip out, as the full list did; it only counts while it is still waiting.
    const includesThis = head.some((c) => c.id === id);
    const total = summaryRes.ok && summaryRes.json.data ? summaryRes.json.data.awaitingReview : head.length;
    return { href: `/clips/${next.id}`, left: Math.max(1, total - (includesThis ? 1 : 0)) };
  }

  async function afterDecision(decision: Decision) {
    const [, next] = await Promise.all([load(), nextWaiting()]);
    const action = next ? { label: `Next clip (${next.left} left)`, href: next.href } : { label: 'Back to review', href: '/approvals' };
    if (decision === 'APPROVED' && clip && clip.publishPosts.length === 0) {
      notify('Clip approved. It has nowhere to post yet: add a posting rule for this creator to publish it.', 'info', action);
    } else {
      notify(decision === 'APPROVED' ? 'Clip approved.' : decision === 'REJECTED' ? 'Clip rejected.'
        : 'Sent back for changes. Editors see your note on this page.', 'success', action);
    }
  }

  /** "Fix these" in the edit check: a new version with only the edits for the flagged checks. */
  async function fixChecks() {
    if (!token || !id || !clip || busy) return;
    setBusy(true);
    const res = await apiRequest(`/api/v1/clips/${id}/fix-checks`, { method: 'POST', token, body: { baseVersion: clip.currentVersion ?? 1 } });
    setBusy(false);
    if (res.ok) {
      await load();
      notify('Making the fixed version. This page updates when it is ready.', 'info');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Something went wrong. Try again.', 'error');
    }
  }

  async function lifecycleAction(action: 'cancel' | 'retry') {
    if (!token || !id || busy) return;
    setBusy(true);
    const res = await apiRequest(`/api/v1/clips/${id}/${action}`, { method: 'POST', token });
    setBusy(false);
    if (res.ok) {
      await load();
      notify(res.status === 202 ? 'Making the clip. This page updates when it is ready.' : (action === 'cancel' ? 'Clip cancelled.' : 'Trying again.'), 'info');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Something went wrong. Try again.', 'error');
    }
  }

  async function setArchived(archive: boolean) {
    if (!token || !id || busy) return;
    setBusy(true);
    const res = await apiRequest<{ results: { ok: boolean; error?: string }[] }>('/api/v1/clips/bulk', {
      method: 'POST', token, body: { action: archive ? 'ARCHIVE' : 'UNARCHIVE', clipIds: [id] },
    });
    setBusy(false);
    const result = res.json.data?.results[0];
    if (res.ok && result?.ok) {
      await load();
      notify(archive ? 'Clip archived. Find it under Archived in the clip library.' : 'Clip brought back from the archive.', 'success');
    } else {
      notify(result?.error ?? (typeof res.json.error === 'string' ? res.json.error : 'Something went wrong. Try again.'), 'error');
    }
  }

  async function uploadAndRender() {
    if (!token || !sourceFile) return;
    setBusy(true);
    try {
      const signed = await apiRequest<{ uploadUrl: string | null }>(`/api/v1/clips/${id}/upload-url`, {
        method: 'POST', token, body: { ext: 'mp4', sizeBytes: sourceFile.size },
      });
      if (!signed.ok || !signed.json.data?.uploadUrl) {
        throw new Error(typeof signed.json.error === 'string' ? signed.json.error : 'Video uploads are not available right now. Try again later.');
      }
      const uploadFailed = 'Upload failed. Check your connection and try again.';
      let upload: Response;
      try {
        upload = await fetch(signed.json.data.uploadUrl, {
          method: 'PUT', body: sourceFile, headers: { 'Content-Type': 'video/mp4' },
        });
      } catch {
        throw new Error(uploadFailed);
      }
      if (!upload.ok) throw new Error(uploadFailed);
      const render = await apiRequest(`/api/v1/clips/${id}/retry`, { method: 'POST', token });
      await load();
      if (!render.ok) throw new Error(typeof render.json.error === 'string' ? render.json.error : 'Could not start making the clip. Try again.');
      notify('Making the clip. This page updates when it is ready.', 'success');
    } catch (error) {
      notify(friendlyError(error instanceof Error ? error.message : '', 'Upload failed. Check your connection and try again.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell
      title={clip?.title ?? 'Clip'}
      subtitle={clip ? `${clip.creator?.displayName ?? 'Creator'} • ${clip.durationSec.toFixed(1)}s • ${humanize(clip.layout)}` : undefined}
      breadcrumb={[{ label: 'Create' }, { label: 'Clips', href: '/clips' }]}
      actions={
        clip && (
          <div className="flex items-center gap-2">
            {clip.executionStatus === 'CANCELLED' || (clip.automationSourceKey &&
              (clip.executionStatus === 'FAILED' || clip.executionStatus === 'TIMED_OUT')) ? (
              <Button size="sm" variant="outline" onClick={() => lifecycleAction('retry')} disabled={busy}>
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> Retry
              </Button>
            ) : clip.executionStatus === 'PENDING' || clip.executionStatus === 'QUEUED' ? (
              // Only waiting jobs can be cancelled; finished or running ones offer nothing to cancel.
              <Button size="sm" variant="ghost" onClick={() => lifecycleAction('cancel')} disabled={busy}>
                Cancel
              </Button>
            ) : null}
            {permissions.includes('clip.review') && (clip.archivedAt ? (
              <Button size="sm" variant="outline" onClick={() => void setArchived(false)} disabled={busy}>
                <ArchiveRestore className="mr-1.5 h-3.5 w-3.5" /> Bring back
              </Button>
            ) : !['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(clip.approvalStatus)
              && !['PENDING', 'QUEUED', 'RUNNING'].includes(clip.executionStatus) ? (
              <Button size="sm" variant="ghost" onClick={() => void setArchived(true)} disabled={busy}>
                <Archive className="mr-1.5 h-3.5 w-3.5" /> Archive
              </Button>
            ) : null)}
          </div>
        )
      }
    >
      {loadError && (
        <div role="alert" className="mb-4 flex items-center gap-3 text-sm">
          <span>{loadError}</span>
          {loadError === CLIP_MISSING ? (
            <a href="/clips" className="text-primary underline">Back to Clip Library</a>
          ) : (
            <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
          )}
        </div>
      )}
      {clip?.archivedAt && (
        <p role="status" className="mb-4 rounded-md border border-border bg-secondary/40 px-3 py-2 text-xs text-muted-foreground">
          This clip is archived. Bring it back to review or change it.
        </p>
      )}
      {clip && (clip.executionStatus === 'FAILED' || clip.executionStatus === 'TIMED_OUT') && (
        <p role="alert" className="mb-4 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs">
          This clip could not be made{clip.errorMessage && !looksTechnical(clip.errorMessage) ? `: ${clip.errorMessage}` : '.'}
          {clip.automationSourceKey ? ' Use Retry to try again.' : ''}
        </p>
      )}
      {/* Media retention deleted this clip's video (errorMessage starts with "Media removed"); its details stay. */}
      {clip?.executionStatus === 'COMPLETED' && clip.errorMessage?.startsWith('Media removed') && (
        <p role="status" className="mb-4 rounded-md border border-border bg-secondary/40 px-3 py-2 text-xs text-muted-foreground">
          {clip.errorMessage}. The clip&apos;s details are kept; its video is no longer stored.
        </p>
      )}
      {!clip ? !loadError && (
        <SkeletonRegion label="Loading the clip" className="space-y-10">
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-7">
              <Skeleton className="mx-auto aspect-[9/16] w-full max-w-xs rounded-xl" />
              <Skeleton className="h-9 w-2/3" />
              <SkeletonLines lines={4} />
            </div>
            <div className="space-y-4 lg:col-span-5">
              <Skeleton className="h-40 w-full rounded-lg" />
              <Skeleton className="h-28 w-full rounded-lg" />
            </div>
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            <Skeleton className="h-40 w-full rounded-lg" />
            <Skeleton className="h-28 w-full rounded-lg" />
          </div>
        </SkeletonRegion>
      ) : (
        <PageStack>
        <div className="grid gap-6 lg:grid-cols-12">
          {/* Left: the preview. It stays in view on wide screens while the right column scrolls, so every check,
              style and caption choice is judged against the picture (and seeking from a check is visible). */}
          <div className="lg:col-span-7 space-y-6 lg:sticky lg:top-16 lg:self-start">
            {mediaError && (
              <div role="alert" className="flex items-center gap-3 text-sm">
                <span>Could not load clip media.</span>
                <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
              </div>
            )}
            {mediaInfo?.signedUrl && (
              // The player takes the current version's shape (9:16, 4:5, 1:1 or 16:9).
              <video ref={playerRef} className="mx-auto block w-full rounded-lg bg-black" style={playerStyle(clip.outputFormat, 70)} controls playsInline src={mediaInfo.signedUrl}
                onPlay={() => recordClipEvent(token, clip.id, 'PLAYED')}>
                {/* Off by default: captions are already burned into the video. The track gives screen
                    readers, transcript tools and viewers who prefer player-styled captions the same text. */}
                {captionTrack && (
                  <track kind="captions" src={captionTrack.url} srcLang={captionTrack.lang} label="Captions (text)" />
                )}
              </video>
            )}
            {/* Not made yet: say so where the video will be, instead of leaving the space empty. */}
            {notMadeYet && !mediaInfo?.signedUrl && (clip.automationSourceKey || mediaInfo?.storageMode !== 'S3_LIVE') && (
              <div role="status" className="flex items-center gap-3 rounded-lg border border-border bg-card p-5 text-sm">
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" aria-hidden />
                <span>
                  {clip.executionStatus === 'RUNNING'
                    ? 'This clip is being made. The video appears here when it is ready.'
                    : 'This clip is waiting its turn to be made. The video appears here when it is ready.'}
                </span>
              </div>
            )}
            {mediaInfo?.signedUrl && clip.executionStatus === 'COMPLETED' && <ClipPreviewActions clipId={clip.id} onClipPage className="justify-center" />}
            {!clip.automationSourceKey && mediaInfo?.storageMode === 'S3_LIVE' && !mediaInfo.signedUrl && (
              <div className="space-y-3 rounded-lg border border-border bg-card p-4">
                <label className="block text-sm" htmlFor="source-mp4">Original video (MP4, up to 250 MB)</label>
                <input id="source-mp4" type="file" accept="video/mp4,.mp4" disabled={busy}
                  onChange={(event) => setSourceFile(event.target.files?.[0] ?? null)} />
                <Button disabled={busy || !sourceFile || sourceFile.size > 250 * 1024 * 1024}
                  onClick={() => void uploadAndRender()}>Upload and make clip</Button>
              </div>
            )}
          </div>

          {/* Right: why it was picked (beside the player, so the reason is read while watching), review, brand check
              and where it posts */}
          <div className="lg:col-span-5 space-y-6">
            {clip.highlight && <WhyThisMoment highlight={clip.highlight} />}
            <ReviewPanel
              clipId={id}
              canDecide={permissions.includes('clip.review')}
              canApprove={clip.executionStatus === 'COMPLETED' && clip.compliancePassed &&
                ['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(clip.approvalStatus) &&
                (mediaInfo?.storageMode === 'LOCAL_SANDBOX' || Boolean(mediaInfo?.signedUrl))}
              canRequestChanges={clip.executionStatus === 'COMPLETED' &&
                ['AWAITING_APPROVAL', 'NEEDS_REVIEW', 'DISQUALIFIED'].includes(clip.approvalStatus)}
              refreshKey={`${clip.approvalStatus}:${clip.currentVersion ?? 1}:${versions.length}`}
              onDecided={afterDecision}
              hasDestinations={clip.publishPosts.length > 0}
            />
            <BrandCheckPanel clipId={id} clipReady={clip.executionStatus === 'COMPLETED'} onChanged={load} />
            {/* What the edit shows, right above the styles that change it. */}
            {clip.executionStatus === 'COMPLETED' && (clip.editReview?.length || readViralScore(clip.viralScore) || readRetentionRisk(clip.retentionRisk)) ? (
              <EditCheckPanel clipId={clip.id} checks={clip.editReview ?? []} canEdit={permissions.includes('clip.edit')}
                viral={readViralScore(clip.viralScore)} risk={readRetentionRisk(clip.retentionRisk)} beats={readStoryBeats(clip.storyBeats)} {...(mediaInfo?.signedUrl ? { onSeek: seekPlayer } : {})}
                fixes={versionPending ? null : readCheckFixes(clip.checkFixes)} onFix={() => void fixChecks()} fixing={busy}
                styleTarget={permissions.includes('clip.edit') && mediaInfo?.signedUrl ? 'edit-style' : undefined} />
            ) : null}
            {/* Right above where it posts: the choice changes those posts' captions. */}
            {permissions.includes('clip.edit') && clip.executionStatus === 'COMPLETED' && mediaInfo?.signedUrl && (
              <EditStylePanel clip={clip} backdropUrl={clip.sourceVideo?.thumbnailUrl ?? null} busyElsewhere={versionPending} onQueued={load} />
            )}
            <CaptionChoicesPanel clipId={clip.id} canChange={permissions.includes('post.schedule')} onApplied={load} />

            <Panel
              id="where-it-posts"
              title="Where it posts"
              count={clip.publishPosts.length}
              action={permissions.includes('post.schedule') && clip.executionStatus === 'COMPLETED' && clip.compliancePassed &&
                !clip.archivedAt && !['REJECTED', 'DISQUALIFIED'].includes(clip.approvalStatus) ? (
                // Lime only when nothing else on the page is the main step: while the clip waits for review,
                // the lime button is the approval above.
                <Button size="sm" variant={clip.publishPosts.length || ['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(clip.approvalStatus) ? 'outline' : 'default'}
                  onClick={() => setPosting(true)}>
                  {clip.publishPosts.length ? 'Add accounts' : 'Post to accounts'}
                </Button>
              ) : undefined}
              bodyClassName={clip.publishPosts.length === 0 ? undefined : 'p-0'}
            >
              {posting && <PostClipDialog clip={clip} open={posting} onClose={() => setPosting(false)} onDone={load} />}
              {clip.publishPosts.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  This clip has nowhere to post yet. Pick accounts to post it to, now or at a set time.
                </p>
              ) : (
                // One ruled row per account, sharing the panel's border.
                <div className="divide-y divide-border">
                  {clip.publishPosts.map((p) => (
                    <div key={p.id} className="space-y-1 px-5 py-3 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-medium">{p.socialAccount?.accountHandle}</span>
                        <Badge variant={p.status.startsWith('PUBLISHED') ? 'success' : 'outline'}>
                          {p.platform === 'TIKTOK' && p.status === 'AWAITING_APPROVAL' && clip.approvalStatus === 'APPROVED'
                            ? 'Ready for TikTok inbox' : humanize(p.status)}
                        </Badge>
                      </div>
                      <div className="font-mono text-[11px] text-muted-foreground">
                        {humanize(p.platform)} • {p.executionMode === 'LIVE_OAUTH' ? 'Live' : 'Test account'}
                      </div>
                      {p.errorMessage && <p className="text-warning">{friendlyError(p.errorMessage, 'This post did not go out. Try again in a minute, or reconnect the account on Social accounts.')}</p>}
                      <PostEditor post={p} canSchedule={permissions.includes('post.schedule')} onSaved={load} />
                    </div>
                  ))}
                </div>
              )}
            </Panel>
          </div>
        </div>

          {/* Below both columns: the words, earlier versions and the quick changes made without the editor. */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Panel title="Transcript" bodyClassName="space-y-3 text-sm">
              <p className="max-h-72 overflow-y-auto leading-relaxed">{clip.transcript}</p>
              <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-border pt-3 text-xs text-muted-foreground">
                <a className="truncate text-primary underline" href={clip.sourceUrl} target="_blank" rel="noreferrer">Source video</a>
                <span>{clip.durationSec.toFixed(1)}s • {clip.editingStyle ? `${clip.editingStyle.name} style` : `${humanize(clip.captionStyle)} captions`}</span>
                <span>Approval: {notMadeYet ? 'once the clip is made' : humanize(clip.approvalStatus)}</span>
                <span>Version {clip.currentVersion ?? 1}</span>
              </div>
            </Panel>
            <div className="space-y-6">
              {versions.length > 1 && (
                <VersionHistory clipId={id} currentVersion={clip.currentVersion ?? 1} versions={versions} />
              )}
              {permissions.includes('clip.edit') && clip.executionStatus === 'COMPLETED' && mediaInfo?.signedUrl && (
                // Changes that need no editor: describe a change in words, remake at a set length, or edit captions as a list.
                <details id="quick-edit" className="group scroll-mt-4 rounded-lg border border-border bg-card">
                  <summary className="cursor-pointer list-none px-5 py-3 marker:hidden">
                    <h2 className="inline font-display text-sm font-semibold">Quick changes</h2>{' '}
                    <span className="text-sm font-normal text-muted-foreground">· describe a change, or remake at a set length</span>
                  </summary>
                  <div className="border-t border-border p-1">
                    <ClipEditor clip={clip} busyElsewhere={versionPending} onQueued={load} />
                  </div>
                </details>
              )}
              {/* Rarely needed, so below the work rather than between the review and the edit check. */}
              {clip.executionStatus === 'COMPLETED' && (
                <ShareLinkPanel key={clip.id} clipId={clip.id} shareToken={clip.shareToken}
                  canShare={permissions.includes('clip.review') || permissions.includes('clip.edit')} />
              )}
            </div>
          </div>
        </PageStack>
      )}
    </AppShell>
  );
}

/**
 * Why an automatic clip's moment was picked: its kind, score and who ranked it, the one-line reason, then a
 * grade per headline quality with the reason behind it. The raw per-quality scores open on demand.
 */
function WhyThisMoment({ highlight }: { highlight: NonNullable<ClipDetail['highlight']> }) {
  const grades = headlines(highlight.scores, highlight.reasons);
  const score = Math.round(highlight.totalScore);
  return (
    <Panel
      title="Why this moment"
      description={<>{HIGHLIGHT_CATEGORY_LABELS[highlight.category] ?? 'Other'} · {highlight.rankedBy === 'RULES' ? 'picked by our rules' : 'picked by AI'}</>}
      action={<span className={cn('font-display text-3xl font-bold tabular-nums', scoreTone(score))} title="How strong the moment is (0-100)">{score}</span>}
      bodyClassName="space-y-4 text-sm"
    >
      {highlight.reason && <p className="leading-relaxed">{highlight.reason}</p>}
      {grades.length > 0 && (
        <dl className="grid gap-2 sm:grid-cols-2">
          {grades.map((g) => (
            <div key={g.key} className="rounded-md bg-secondary/50 px-3 py-2">
              <dt className="flex items-center justify-between text-xs font-medium">
                <span>{g.label}</span><span className={cn('font-semibold', scoreTone(g.score))}>{grade(g.score)}</span>
              </dt>
              <dd className="mt-0.5 text-xs text-muted-foreground">{g.reason ?? g.help}</dd>
            </div>
          ))}
        </dl>
      )}
      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Every score</summary>
        <ul className="mt-2 grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
          {SCORE_DIMENSIONS.filter((d) => typeof highlight.scores[d] === 'number').map((d) => (
            <li key={d} className="flex items-center gap-2">
              <span className="w-32 shrink-0">{SCORE_DIMENSION_LABELS[d].label}</span>
              <span className="h-1.5 flex-1 overflow-hidden rounded bg-muted" aria-hidden>
                <span className="block h-full bg-primary" style={{ width: `${highlight.scores[d]}%` }} />
              </span>
              <span className="w-8 text-right font-mono">{highlight.scores[d]}</span>
            </li>
          ))}
        </ul>
      </details>
    </Panel>
  );
}
