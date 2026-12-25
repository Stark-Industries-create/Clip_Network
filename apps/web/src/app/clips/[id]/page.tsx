'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Archive, ArchiveRestore, Download, Loader2, Trash2 } from 'lucide-react';
import { frameSizeOf } from '@clip-network/shared/client';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/dialog';
import { Thumbnail } from '@/components/ui/profile-photo';
import { Skeleton, SkeletonLines, SkeletonRegion } from '@/components/ui/skeleton';
import { VideoPlayer } from '@/components/ui/video-player';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { BrandCheckPanel } from '@/components/campaigns/BrandCheckPanel';
import { CaptionChoicesPanel } from '@/components/clips/CaptionChoicesPanel';
import { ClipEditor } from '@/components/clips/ClipEditor';
import { recordClipEvent, warmEditor } from '@/components/clips/ClipPreviewActions';
import { Fold, FoldGroup, revealFold } from '@/components/clips/detail/Fold';
import { ClipAtAGlance } from '@/components/clips/detail/ClipAtAGlance';
import { ClipTabs, type ClipTab } from '@/components/clips/detail/ClipTabs';
import { TimelineExport } from '@/components/clips/detail/TimelineExport';
import { SignInAgain, WhereItPosts } from '@/components/clips/detail/WhereItPosts';
import { WhyThisMoment, type MomentPick } from '@/components/clips/detail/WhyThisMoment';
import { readCheckFixes, summarizeEditChecks, type EditCheck } from '@/components/clips/edit-check';
import { EditCheckPanel } from '@/components/clips/EditCheckPanel';
import { EditStylePanel } from '@/components/clips/EditStylePanel';
import { PostClipDialog } from '@/components/clips/PostClipDialog';
import { readRetentionRisk } from '@/components/clips/retention-risk';
import { ReviewHistory, ReviewOptions } from '@/components/clips/ReviewPanel';
import { readStoryBeats } from '@/components/clips/story-beats';
import { useClipActions } from '@/components/clips/useClipActions';
import { deleteQuestion } from '@/components/clips/library/useBulkActions';
import { UNDO_WINDOW_MS, useUndoWindow } from '@/components/clips/undo-window';
import { SeriesPanel } from '@/components/clips/ClipSeries';
import { VersionHistory, type ClipVersionRow } from '@/components/clips/VersionHistory';
import { ClipActions, once } from '@/components/clips/video/NowPlaying';
import { readViralScore } from '@/components/clips/viral-score';
import { publishNow } from '@/components/publishing/publish-now';
import { fromLocalInput } from '@/components/publishing/PostEditor';
import { ShareLinkPanel } from '@/components/share/ShareLinkPanel';
import { ApprovalLinkPanel } from '@/components/share/ApprovalLinkPanel';
import { workspaceHeader } from '@/lib/active-workspace';
import {
  approvalReach, inboxPost, mainAction, maybeLive, needsUpload, pageHeading, pageWords, postsToRetry, postsToSend, toVideoClip,
  waitsForDecision, withChange, type Change, type DetailClip,
} from '@/lib/clip-page';
import { clock, headlines } from '@/lib/clip-scores';
import { clipWatched } from '@/lib/first-clip-offer';
import { isLandscapeFormat } from '@/lib/formats';
import { friendlyError, humanize } from '@/lib/humanize';
import { API_BASE, apiRequest, type ClipJob, type ClipListItem, type ClipSummary } from '@/lib/saas-types';
import { HIGHLIGHT_CATEGORY_LABELS } from '@/lib/scoring';
import { upgradeHref } from '@/lib/upgrade';
import { usePolling } from '@/lib/use-polling';
import { beingMade, flowState, openPosts, unsettled } from '@/lib/video-flow';
import { cn } from '@/lib/utils';

type ClipDetail = Omit<ClipJob, 'publishPosts' | 'highlight'> & DetailClip & {
  assScript: string;
  transcript: string;
  /** Set while the public share link (/c/<token>) is on. */
  shareToken?: string | null;
  /** Editorial checks from the last render's edit plan; null for clips rendered before they existed. */
  editReview?: EditCheck[] | null;
  retentionRisk?: unknown;
  storyBeats?: unknown;
  checkFixes?: unknown;
  /** Advisory viral potential of the version shown now; null until rendered. */
  viralScore?: unknown;
  /** Why an automatic clip's moment was picked. */
  highlight?: MomentPick | null;
};

interface MediaUrlInfo {
  storageMode: string;
  objectKey: string;
  signedUrl: string | null;
}

const CLIP_MISSING = 'This clip no longer exists. It may have been deleted.';
const MAX_UPLOAD = 250 * 1024 * 1024;
/** A post due this soon is watched closely, so the page shows it going out. */
const SOON_MS = 120_000;
/** How long a clip made by hand may take to show as started. */
const STARTING_MS = 15_000;
const errorText = (error: unknown, fallback: string) => (typeof error === 'string' ? error : fallback);
const BRAND_WORD: Record<string, string> = { PASSED: 'Passed', NEEDS_REVIEW: 'Worth a look', FAILED: 'Breaks a rule' };
/** The main button fills its column: the same place and size whatever it says. */
const MAIN = 'h-11 w-full';
const SIDE = 'h-10 min-w-0 flex-1 px-3';
/** A link that takes the place of the button just pressed: the second half of a double click must not leave the page. */
const notTwice = (event: React.MouseEvent) => { if (event.detail > 1) event.preventDefault(); };

/** A fresh page per clip, so nothing of one clip (a note, a change on its way) can land on the next. */
export default function ClipPage() {
  const { id } = useParams<{ id: string }>();
  return <OneClip key={id} id={id} />;
}

/** One clip: watch it, do the one next thing, go on to the next clip. Everything else is a closed line. */
function OneClip({ id }: { id: string }) {
  const { token, notify, permissions, workspace } = useAuth();
  const router = useRouter();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [clip, setClip] = useState<ClipDetail | null>(null);
  const [versions, setVersions] = useState<ClipVersionRow[]>([]);
  const [media, setMedia] = useState<MediaUrlInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mediaError, setMediaError] = useState(false);
  const [captionTrack, setCaptionTrack] = useState<{ url: string; lang: string } | null>(null);
  // A change on its way to the server is already shown (withChange); it is taken back if the server refuses.
  const [change, setChange] = useState<Change | null>(null);
  // What the page is busy with when the result cannot be shown ahead.
  const [working, setWorking] = useState<'stop' | 'cancel-posts' | 'archive' | 'fix' | 'upload' | 'delete' | null>(null);
  // An approval held for its undo seconds (approveWithUndo).
  const [holding, setHolding] = useState(false);
  const { hold: holdApproval, undo: undoApproval } = useUndoWindow();
  const [posting, setPosting] = useState(false);
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const [postAt, setPostAt] = useState('');
  const [next, setNext] = useState<{ href: string; left: number } | null>(null);
  const playerRef = useRef<HTMLVideoElement>(null);
  // Set at once, unlike state: the second half of a double click must not send the same thing again.
  const locked = useRef(false);
  // Answers never go backwards: one older than what is shown, or asked for before a change was made, is dropped. A slow
  // answer still counts while nothing newer has arrived.
  const asked = useRef(0);
  const applied = useRef(0);
  // The video link in use, and whether the next answer should replace it (it expired, or the video would not load).
  const link = useRef<{ key: string | null; renew: boolean; renewed: boolean }>({ key: null, renew: false, renewed: false });
  // A clip made by hand starts a moment after the server says yes; until then its row still asks for the video.
  const startedAt = useRef(0);
  // Someone can go on to the next clip before this one's answer is back.
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  // The clip waited for a decision when the page opened, so one made since then was made on this visit.
  const cameToDecide = useRef(false);

  const canReview = permissions.includes('clip.review');
  const canEdit = permissions.includes('clip.edit');
  const canSchedule = permissions.includes('post.schedule');
  // Making, stopping and sending are for members and up, the only roles that can both review and edit.
  const member = canReview && canEdit;

  const load = useCallback(async () => {
    if (!token || !id) return;
    const turn = ++asked.current;
    const [cRes, mRes, vRes] = await Promise.all([
      apiRequest<ClipDetail>(`/api/v1/clips/${id}`, { token }).catch(() => null),
      apiRequest<MediaUrlInfo>(`/api/v1/clips/${id}/media-url`, { token }).catch(() => null),
      apiRequest<{ versions: ClipVersionRow[] }>(`/api/v1/clips/${id}/versions`, { token }).catch(() => null),
    ]);
    if (turn < applied.current) return;
    applied.current = turn;
    const data = cRes?.ok ? cRes.json.data : null;
    if (data) {
      if (Date.now() - startedAt.current < STARTING_MS && !['RUNNING', 'COMPLETED'].includes(data.executionStatus)) data.executionStatus = 'RUNNING';
      if (waitsForDecision(data)) cameToDecide.current = true;
      setClip(data);
    }
    if (vRes?.ok && vRes.json.data) setVersions(vRes.json.data.versions);
    const info = mRes?.ok ? mRes.json.data : null;
    const key = info?.signedUrl ? info.objectKey : null;
    // Every answer signs a new link to the same file. Keep the one that is playing, or each refresh starts it over.
    if (info && (!key || key !== link.current.key || link.current.renew)) {
      link.current = { ...link.current, key, renew: false };
      setMedia(info);
      setMediaError(false);
    } else if (!info && !link.current.key) setMediaError(true);
    setLoadError(data ? null : cRes?.status === 404 ? CLIP_MISSING : 'Could not load this clip. Check your connection and try again.');
  }, [token, id]);

  useEffect(() => { void load(); }, [load]);
  /** A link can expire while the clip sits paused: fetch a new one, once, unless someone asks again. */
  const renewLink = useCallback((again: boolean) => {
    if (link.current.renewed && !again) { setMediaError(true); return; }
    link.current = { ...link.current, renew: true, renewed: true };
    void load();
  }, [load]);
  const { download, busyIds } = useClipActions(load);

  const shown = clip && change ? withChange(clip, change) : clip;
  const video = shown ? toVideoClip(shown) : null;
  const state = video ? flowState(video) : null;
  const versionPending = versions.some((v) => v.version > 1 && (v.renderStatus === 'QUEUED' || v.renderStatus === 'RUNNING'));
  const upload = Boolean(shown && needsUpload(shown, media?.storageMode));
  const rendering = versionPending || Boolean(video && beingMade(video) && !upload);
  const soon = Boolean(video && (video.finalCheck || video.publishPosts.some((post) => post.status === 'PUBLISHING'
    || (post.status === 'SCHEDULED' && post.scheduledFor && new Date(post.scheduledFor).getTime() < Date.now() + SOON_MS))));
  // A finished clip is watched too, slowly: its brand check or Autopilot may still block, approve or post it.
  const watching = Boolean(video && !video.archivedAt && (unsettled(video) || openPosts(video).length > 0));
  usePolling(load, rendering ? 3000 : soon ? 4000 : 15_000, rendering || soon || watching);

  // Load the captions as a text track. The request needs the user's token, so the file is fetched
  // here and handed to the player as a same-origin blob URL.
  const signedUrl = media?.signedUrl;
  useEffect(() => {
    if (!token || !id || !signedUrl) return;
    let url: string | null = null;
    let active = true;
    void fetch(`${API_BASE}/api/v1/clips/${id}/captions.vtt`, { credentials: 'include', headers: workspaceHeader() })
      .then(async (res) => {
        if (!active || !res.ok) return;
        const lang = res.headers.get('X-Caption-Language') ?? 'und';
        const text = await res.text();
        if (!active) return;
        url = URL.createObjectURL(new Blob([text], { type: 'text/vtt' }));
        setCaptionTrack({ url, lang });
      })
      .catch(() => {});
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
      setCaptionTrack(null);
    };
  }, [token, id, signedUrl]);

  // The next clip that waits for a decision, known before this one is decided, so the way on is there at once.
  const loaded = clip !== null;
  const undecided = clip !== null && waitsForDecision(clip);
  useEffect(() => {
    if (!token || !canReview || !loaded) return;
    let live = true;
    // The first two clips of the review queue (one may be this clip) and the queue's size, instead of every clip.
    void Promise.all([
      apiRequest<ClipListItem[]>('/api/v1/clips?view=list&queue=review&limit=2', { token }),
      apiRequest<ClipSummary>('/api/v1/clips/summary', { token }),
    ]).then(([res, summary]) => {
      if (!live) return;
      const head = res.ok ? res.json.data ?? [] : [];
      const other = head.find((c) => c.id !== id);
      const total = summary.ok && summary.json.data ? summary.json.data.awaitingReview : head.length;
      setNext(other ? { href: `/clips/${other.id}`, left: Math.max(1, total - (undecided ? 1 : 0)) } : null);
    }).catch(() => undefined);
    return () => { live = false; };
  }, [token, canReview, loaded, undecided, id]);

  // A link to one part (#where-it-posts, #share) lands before the clip is loaded, so go there once it is.
  useEffect(() => {
    if (!loaded) return;
    const go = () => { if (window.location.hash.length > 1) revealFold(window.location.hash.slice(1)); };
    go();
    window.addEventListener('hashchange', go);
    return () => window.removeEventListener('hashchange', go);
  }, [loaded]);

  // A time in the edit check jumps the player there and brings it into view.
  const seekPlayer = useCallback((sec: number) => {
    const player = playerRef.current;
    if (!player) return;
    player.currentTime = sec;
    player.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    player.focus({ preventScroll: true });
  }, []);

  /** Shows a change at once, sends it, and reads the clip back. A refusal takes it back and says why. */
  async function make(wanted: Change, send: () => Promise<{ ok: boolean; status: number; json: { error?: unknown } }>, fallback: string) {
    if (!token || locked.current) return false;
    locked.current = true;
    setChange(wanted);
    const res = await send().catch(() => null);
    // Kept on the page's own copy as well, in case reading the clip back fails.
    if (res?.ok) setClip((now) => now && withChange(now, wanted));
    else {
      const why = errorText(res?.json.error, fallback);
      // On another clip by now: say which one this is about, with the way back to it.
      if (!here.current) notify(`“${clip?.title ?? 'The last clip'}”: ${why}`, 'error', { label: 'Open that clip', href: `/clips/${id}` });
      else notify(why, 'error', res?.status === 402 ? { label: 'Upgrade', href: upgradeHref(workspace?.planTier) } : undefined);
    }
    applied.current = asked.current + 1;
    await load();
    setChange(null);
    locked.current = false;
    return Boolean(res?.ok);
  }

  function decisionBody(decision: 'APPROVED' | 'REJECTED' | 'CHANGES_REQUESTED') {
    const scheduledFor = decision === 'APPROVED' && clip && approvalReach(clip) ? fromLocalInput(postAt) : null;
    return { scheduledFor, body: { decision, ...(note.trim() ? { notes: note.trim() } : {}), ...(scheduledFor ? { scheduledFor } : {}) } };
  }

  async function decide(decision: 'APPROVED' | 'REJECTED' | 'CHANGES_REQUESTED') {
    const { scheduledFor, body } = decisionBody(decision);
    const ok = await make(
      decision === 'APPROVED' ? { kind: 'approve', scheduledFor } : { kind: decision === 'REJECTED' ? 'reject' : 'ask-changes' },
      () => apiRequest(`/api/v1/clips/${id}/decision`, { method: 'POST', token, body }),
      'Could not save your decision. Try again.',
    );
    if (ok) { setNote(''); setPostAt(''); }
  }

  /**
   * Approve with the same few seconds to undo as the review queue. Leaving the page sends it straight away;
   * the edits made here (note, posting time) are read when the button is pressed.
   */
  function approveWithUndo() {
    if (holding || locked.current || !token) return;
    const key = `approve:${id}`;
    const { body } = decisionBody('APPROVED');
    setHolding(true);
    holdApproval(key, async (leaving) => {
      if (leaving) {
        await apiRequest(`/api/v1/clips/${id}/decision`, { method: 'POST', token, body, keepalive: true }).catch(() => null);
        return;
      }
      setHolding(false);
      await decide('APPROVED');
    });
    notify(`Approved. It posts in ${UNDO_WINDOW_MS / 1000} seconds.`, 'info', {
      label: 'Undo',
      onClick: () => {
        if (undoApproval(key)) {
          setHolding(false);
          notify('Undone. The clip still waits for review.', 'info');
        } else {
          notify('Too late to undo: it is already posting.', 'info');
        }
      },
    });
  }

  async function reject() {
    if (await confirm({ title: 'Reject this clip?', description: 'It will not be posted.', confirmLabel: 'Reject', destructive: true })) await decide('REJECTED');
  }

  /** Sends posts now: ones that wait for a person, or ones that failed. */
  async function sendPosts(kind: 'send' | 'retry') {
    if (!clip) return;
    const posts = kind === 'send' ? postsToSend(clip) : postsToRetry(clip);
    if (!posts.length) return;
    const unsure = posts.filter(maybeLive).map((post) => post.socialAccount?.accountHandle ?? humanize(post.platform));
    if (unsure.length && !await confirm({
      title: `Post again to ${unsure.join(', ')}?`, description: `It may already be live on ${unsure.join(', ')}. Check the account first so it doesn't post twice.`,
      confirmLabel: 'Post again',
    })) return;
    await make({ kind: 'send', postIds: posts.map((post) => post.id) }, async () => {
      // One after the other: the server answers each post when its upload is through.
      const results = [];
      for (const post of posts) {
        const sent = await publishNow(token!, post).catch(() => null);
        results.push({ ok: Boolean(sent?.ok), status: 0, json: { error: sent?.message } });
      }
      // What each account did is in the list; a refusal is said out loud as well.
      return results.find((res) => !res.ok) ?? results[0]!;
    }, 'Could not post this clip. Try again.');
  }

  const retryClip = () => make({ kind: 'retry-clip' }, async () => {
    const res = await apiRequest(`/api/v1/clips/${id}/retry`, { method: 'POST', token });
    if (res.ok && !clip?.automationSourceKey) startedAt.current = Date.now();
    return res;
  }, 'Could not make this clip. Try again.');

  const WORK_FAILED: Record<NonNullable<typeof working>, string> = {
    stop: 'Could not stop this clip. Try again.',
    'cancel-posts': 'Could not cancel the post. Try again.',
    archive: 'Could not change the archive. Try again.',
    fix: 'Could not make the fixed version. Try again.',
    upload: 'Could not upload the video. Try again.',
    delete: 'Could not delete this clip. Try again.',
  };

  /** For work whose result cannot be shown ahead: the button says what it does until the page has the answer. */
  async function work(kind: NonNullable<typeof working>, act: () => Promise<void>) {
    if (!token || locked.current) return;
    locked.current = true;
    setWorking(kind);
    try { await act(); } catch { notify(WORK_FAILED[kind], 'error'); }
    applied.current = asked.current + 1;
    await load();
    setWorking(null);
    locked.current = false;
  }

  const stopClip = () => work('stop', async () => {
    // Only while it is being made: a clip that finished since the last refresh is never thrown away.
    const res = await apiRequest<{ backToMoments: boolean }>(`/api/v1/clips/${id}/cancel`, { method: 'POST', token, body: { onlyIfMaking: true } });
    startedAt.current = 0;
    if (res.ok) notify(res.json.data?.backToMoments ? "Stopped. The moment is back on the list and doesn't count against your plan." : 'Stopped. Nothing will be posted.', 'success');
    else notify(errorText(res.json.error, 'Could not stop this clip. Try again.'), 'error');
  });

  const cancelPosts = () => work('cancel-posts', async () => {
    const posts = video ? openPosts(video) : [];
    const results = await Promise.all(posts.map((post) => apiRequest(`/api/v1/publish-queue/${post.id}/cancel`, { method: 'POST', token, body: {} }).catch(() => null)));
    const failed = results.filter((res) => !res?.ok);
    if (failed.length) {
      notify(`${failed.length < posts.length ? `${posts.length - failed.length} of ${posts.length} posts cancelled. ` : ''}${errorText(failed[0]?.json.error, 'Could not cancel the post. Try again.')}`, 'error');
    } else notify(`${posts.length === 1 ? 'Post' : `${posts.length} posts`} cancelled. The clip is kept.`, 'success');
  });

  /** "Fix these" in the edit check: a new version with only the edits for the flagged checks. */
  const fixChecks = () => work('fix', async () => {
    const res = await apiRequest(`/api/v1/clips/${id}/fix-checks`, { method: 'POST', token, body: { baseVersion: clip?.currentVersion ?? 1 } });
    if (res.ok) notify('Making the fixed version.', 'info');
    else notify(errorText(res.json.error, 'Could not make the fixed version. Try again.'), 'error');
  });

  const setArchived = (archive: boolean) => work('archive', async () => {
    const res = await apiRequest<{ results: { ok: boolean; error?: string }[] }>('/api/v1/clips/bulk', {
      method: 'POST', token, body: { action: archive ? 'ARCHIVE' : 'UNARCHIVE', clipIds: [id] },
    });
    const result = res.json.data?.results[0];
    if (!res.ok || !result?.ok) notify(result?.error ?? errorText(res.json.error, 'Could not change the archive. Try again.'), 'error');
    else if (archive) notify('Clip archived.', 'success');
  });

  const deleteClip = async () => {
    if (!await confirm(deleteQuestion(1, clip?.title))) return;
    await work('delete', async () => {
      const res = await apiRequest<{ results: { ok: boolean; error?: string }[] }>('/api/v1/clips/bulk', { method: 'POST', token, body: { action: 'DELETE', clipIds: [id] } });
      const result = res.json.data?.results[0];
      if (!res.ok || !result?.ok) notify(result?.error ?? errorText(res.json.error, 'Could not delete this clip. Try again.'), 'error');
      else { notify('Clip deleted.', 'success'); router.push('/clips'); }
    });
  };

  const uploadAndRender = () => work('upload', async () => {
    if (!sourceFile) return;
    try {
      const signed = await apiRequest<{ uploadUrl: string | null }>(`/api/v1/clips/${id}/upload-url`, {
        method: 'POST', token, body: { ext: 'mp4', sizeBytes: sourceFile.size },
      });
      if (!signed.ok || !signed.json.data?.uploadUrl) throw new Error(errorText(signed.json.error, 'Video uploads are not available right now. Try again later.'));
      const sent = await fetch(signed.json.data.uploadUrl, { method: 'PUT', body: sourceFile, headers: { 'Content-Type': 'video/mp4' } }).catch(() => null);
      if (!sent?.ok) throw new Error('Upload failed. Check your connection and try again.');
      const render = await apiRequest(`/api/v1/clips/${id}/retry`, { method: 'POST', token });
      if (!render.ok) throw new Error(errorText(render.json.error, 'Could not start making the clip. Try again.'));
      startedAt.current = Date.now();
      setSourceFile(null);
    } catch (error) {
      notify(friendlyError(error instanceof Error ? error.message : '', 'Could not upload the video. Check your connection and try again.'), 'error');
    }
  });

  const busy = change !== null || working !== null || holding;
  const rights = { canReview, canEdit, canSchedule };
  const decided = Boolean(shown && cameToDecide.current && !waitsForDecision(shown) && !beingMade(toVideoClip(shown)));
  const action = shown ? mainAction(shown, { ...rights, storageMode: media?.storageMode, hasNext: next !== null, decided }) : null;

  const nextLabel = next ? `Next clip (${next.left} left)` : null;
  const editLink = (main: boolean) => (
    <Button key="edit" variant={main ? 'default' : 'outline'} className={main ? MAIN : SIDE} asChild>
      <Link href={`/clips/${id}/edit`} onMouseEnter={() => warmEditor(token, id)} onFocus={() => warmEditor(token, id)} onTouchStart={() => warmEditor(token, id)}>
        {main && state === 'fix' ? 'Fix it in the editor' : 'Edit'}
      </Link>
    </Button>
  );
  const nextLink = (main: boolean) => next && (
    <Button key="next" variant={main ? 'default' : 'outline'} className={main ? MAIN : SIDE} asChild><Link href={next.href} onClick={notTwice}>{nextLabel}</Link></Button>
  );

  function mainButton(current: ClipDetail): React.ReactNode {
    const reach = approvalReach(current);
    const send = postsToSend(current);
    switch (action) {
      case 'approve': return <Button className={MAIN} disabled={busy} onClick={once(approveWithUndo)}>{holding ? `Posting in ${UNDO_WINDOW_MS / 1000} s…` : <>Approve &amp; post to {reach}</>}</Button>;
      case 'approve-only': return <Button className={MAIN} disabled={busy} onClick={once(approveWithUndo)}>{holding ? 'Approving…' : 'Approve'}</Button>;
      case 'pick-accounts': return <Button className={MAIN} disabled={busy} onClick={() => setPosting(true)}>{state === 'review' ? 'Approve & post' : 'Post now'}</Button>;
      case 'send': return <Button className={MAIN} disabled={busy} onClick={once(() => void sendPosts('send'))}>{send.every(inboxPost) ? 'Send to TikTok inbox' : 'Post now'}</Button>;
      case 'retry-posts': return <Button className={MAIN} disabled={busy} onClick={once(() => void sendPosts('retry'))}>Try again</Button>;
      case 'retry-clip': return <Button className={MAIN} disabled={busy} onClick={once(() => void retryClip())}>Try again</Button>;
      case 'bring-back': return <Button className={MAIN} disabled={busy} onClick={once(() => void setArchived(false))}><ArchiveRestore aria-hidden className="h-4 w-4" /> {working === 'archive' ? 'Bringing back…' : 'Bring back'}</Button>;
      case 'edit': return editLink(true);
      case 'next': return nextLink(true);
      case 'all-clips': return <Button className={MAIN} asChild><Link href="/clips" onClick={notTwice}>All clips</Link></Button>;
      case 'sign-in': return <SignInAgain clipId={id} className={MAIN} variant="default" />;
      case 'upload': return (
        <div className="space-y-3">
          <label className="block text-sm" htmlFor="source-mp4">Original video (MP4, up to 250 MB)</label>
          <input id="source-mp4" type="file" accept="video/mp4,.mp4" disabled={busy} className="block w-full text-sm"
            onChange={(event) => setSourceFile(event.target.files?.[0] ?? null)} />
          {sourceFile && sourceFile.size > MAX_UPLOAD && <p role="alert" className="text-xs text-destructive">This file is larger than 250 MB.</p>}
          <Button className={MAIN} disabled={busy || !sourceFile || sourceFile.size > MAX_UPLOAD} onClick={once(() => void uploadAndRender())}>
            {working === 'upload' && <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" />}
            {working === 'upload' ? 'Uploading…' : 'Upload and make the clip'}
          </Button>
        </div>
      );
      default: return null;
    }
  }

  const editable = Boolean(canEdit && shown && shown.executionStatus === 'COMPLETED' && shown.outputMp4Path && !shown.archivedAt);
  const waits = Boolean(shown && waitsForDecision(shown));
  // Being made, also when only its file is missing: both can still be called off.
  const stoppable = Boolean(member && video && beingMade(video));
  const open = video && !waits && !stoppable ? openPosts(video) : [];

  function besideButtons(current: ClipDetail): React.ReactNode {
    const buttons = [
      stoppable && (
        <Button key="stop" variant="outline" className={SIDE} disabled={busy} onClick={once(() => void stopClip())}>
          {working === 'stop' ? 'Stopping…' : state === 'making' ? 'Stop' : 'Cancel'}
        </Button>
      ),
      editable && action !== 'edit' && editLink(false),
      waits && canReview && <Button key="reject" variant="outline" className={SIDE} disabled={busy} onClick={once(() => void reject())}>Reject</Button>,
      open.length > 0 && canSchedule && (
        <Button key="cancel-posts" variant="outline" className={SIDE} disabled={busy} onClick={once(() => void cancelPosts())}>
          {working === 'cancel-posts' ? 'Cancelling…' : open.length === 1 ? 'Cancel post' : 'Cancel posts'}
        </Button>
      ),
      current.executionStatus === 'CANCELLED' && member && action !== 'retry-clip' && (
        <Button key="retry" variant="outline" className={SIDE} disabled={busy} onClick={once(() => void retryClip())}>Try again</Button>
      ),
      decided && action !== 'next' && nextLink(false),
    ].filter(Boolean);
    return buttons.length > 0 && <div className="flex flex-wrap gap-2">{buttons}</div>;
  }

  const askable = Boolean(shown && canReview && !shown.archivedAt && shown.executionStatus === 'COMPLETED' && (waits || shown.approvalStatus === 'DISQUALIFIED'));
  const size = frameSizeOf(shown?.outputFormat);
  const wide = isLandscapeFormat(shown?.outputFormat);
  // As tall as the screen allows with the page's name above it, and never wider than its column.
  const playerBox = { aspectRatio: `${size.width} / ${size.height}`, maxWidth: `min(100%, calc(var(--player-h) * ${size.width / size.height}))` };
  const viral = readViralScore(shown?.viralScore);
  const risk = readRetentionRisk(shown?.retentionRisk);
  const checks = summarizeEditChecks(shown?.editReview ?? []);
  const made = shown?.executionStatus === 'COMPLETED';
  const brandWrong = made && (shown?.campaignStatus === 'FAILED' || shown?.campaignStatus === 'NEEDS_REVIEW' || shown?.compliancePassed === false);
  const lastVersion = versions.reduce<ClipVersionRow | null>((last, v) => (!last || v.version > last.version ? v : last), null);
  const canAddAccounts = Boolean(shown && canSchedule && made && shown.compliancePassed && !shown.archivedAt
    && !['REJECTED', 'DISQUALIFIED'].includes(shown.approvalStatus) && action !== 'pick-accounts' && !busy);

  // The parts below the main action, as tabs: one purpose per tab instead of one long scroll.
  const postsList = (shown?.publishPosts ?? []).filter((post) => post.status !== 'CANCELLED');
  const isPosted = (status: string) => ['SUBMITTED', 'PUBLISHED', 'PUBLISHED_LIVE', 'PUBLISHED_SANDBOX'].includes(status);
  const checksWrong = checks.open > 0 && waits;
  const brandFlag = Boolean(brandWrong && (waits || shown?.approvalStatus === 'DISQUALIFIED' || state === 'fix'));
  const showTab = (key: string) => document.getElementById(`clip-tab-${key}`)?.click();
  const tabs: ClipTab[] = !shown ? [] : [
    {
      key: 'overview', label: 'Overview', anchors: ['why-this-moment'],
      content: (
        <>
          <ClipAtAGlance
            moment={shown.highlight ? {
              score: shown.highlight.totalScore,
              category: HIGHLIGHT_CATEGORY_LABELS[shown.highlight.category] ?? 'Other',
              grades: headlines(shown.highlight.scores, shown.highlight.reasons),
            } : null}
            viral={made ? viral : null}
            checks={made && checks.ordered.length ? { passed: checks.ordered.length - checks.open, open: checks.open } : null}
            brand={{ word: !made ? 'Runs once the clip is made' : brandWrong && !BRAND_WORD[shown.campaignStatus ?? ''] ? 'Breaks a rule' : BRAND_WORD[shown.campaignStatus ?? ''] ?? 'Not checked yet', wrong: brandFlag }}
            posts={{
              total: postsList.length,
              posted: postsList.filter((post) => isPosted(post.status)).length,
              scheduled: postsList.filter((post) => ['AWAITING_APPROVAL', 'SCHEDULED', 'PUBLISHING'].includes(post.status)).length,
              failed: postsList.filter((post) => ['FAILED', 'BLOCKED'].includes(post.status)).length,
            }}
            lengthSec={Number.isFinite(shown.durationSec) ? shown.durationSec : null}
            versions={Math.max(1, versions.length)}
            onOpen={showTab} />
          {shown.highlight && <FoldGroup label="Why this moment">
              {shown.highlight && (
                <Fold id="why-this-moment" title="Why this moment" defaultOpen summary={<><span className="font-mono tabular-nums">{Math.round(shown.highlight.totalScore)} / 100</span> · {HIGHLIGHT_CATEGORY_LABELS[shown.highlight.category] ?? 'Other'}</>}>
                  <WhyThisMoment highlight={shown.highlight} />
                </Fold>
              )}
          </FoldGroup>}
        </>
      ),
    },
    {
      key: 'titles', label: 'Titles', anchors: ['title-and-hashtags'],
      content: <FoldGroup label="Title and hashtag ideas">
              {/* A new list of accounts is a new list of captions to change. */}
              <Fold id="title-and-hashtags" title="Title and hashtag ideas" summary="From what people search now" defaultOpen>
                <CaptionChoicesPanel key={clip?.publishPosts.map((post) => post.id).join()} clipId={id} canChange={canSchedule} onApplied={load} />
              </Fold>
      </FoldGroup>,
    },
    {
      key: 'checks', label: 'Checks', anchors: ['edit-check', 'brand-check'], attention: checksWrong || brandFlag,
      content: <FoldGroup label="Checks">
              {made && (shown.editReview?.length || viral || risk) ? (
                <Fold id="edit-check" title="Edit check" defaultOpen wrong={checks.open > 0 && waits}
                  summary={checks.open ? `${checks.open} worth a look` : checks.ordered.length ? (checks.missing.length ? `${checks.ordered.length} checked` : 'All good') : 'Estimates only'}>
                  <EditCheckPanel clipId={id} checks={shown.editReview ?? []} canEdit={editable} viral={viral} risk={risk} beats={readStoryBeats(shown.storyBeats)}
                    {...(signedUrl ? { onSeek: seekPlayer } : {})}
                    fixes={versionPending ? null : readCheckFixes(shown.checkFixes)} onFix={() => void fixChecks()} fixing={working === 'fix'}
                    styleTarget={editable ? 'clip-style' : undefined} />
                </Fold>
              ) : null}
              <Fold id="brand-check" title="Brand check" wrong={brandWrong && (waits || shown.approvalStatus === 'DISQUALIFIED' || state === 'fix')}
                summary={!made ? 'Runs once the clip is made' : brandWrong && !BRAND_WORD[shown.campaignStatus ?? ''] ? 'Breaks a rule' : BRAND_WORD[shown.campaignStatus ?? ''] ?? 'Not checked yet'}>
                <BrandCheckPanel clipId={id} clipReady={made} onChanged={load} />
              </Fold>
      </FoldGroup>,
    },
    ...((editable || versions.length > 1) ? [{
      key: 'edit', label: 'Edit', anchors: ['clip-style', 'quick-edit', 'versions'], attention: lastVersion?.renderStatus === 'FAILED',
      content: <FoldGroup label="Change the clip">

                {editable && (
                  <Fold id="clip-style" title="Edit style" defaultOpen summary={shown.editingStyle?.name ?? `${humanize(shown.captionStyle)} captions`}>
                    <EditStylePanel key={shown.currentVersion ?? 1} clip={shown} busyElsewhere={versionPending} onQueued={load} />
                  </Fold>
                )}
                {editable && (
                  // Changes that need no editor: describe a change in words, remake at a set length, or edit captions as a list.
                  <Fold id="quick-edit" title="Quick changes" summary="In words, or at a set length">
                    <ClipEditor clip={shown} busyElsewhere={versionPending} onQueued={load} />
                  </Fold>
                )}
                {versions.length > 1 && (
                  <Fold id="versions" title="Versions" wrong={lastVersion?.renderStatus === 'FAILED'}
                    summary={lastVersion?.renderStatus === 'FAILED' ? 'The newest one could not be made' : versionPending ? 'A new one is being made' : `${versions.length}, showing ${shown.currentVersion ?? 1}`}>
                    <VersionHistory clipId={id} currentVersion={shown.currentVersion ?? 1} versions={versions} />
                  </Fold>
                )}
                    </FoldGroup>,
    }] : []),
    {
      key: 'details', label: 'Details', anchors: ['review-history', 'transcript', 'approval-link', 'share'],
      attention: shown.approvalStatus === 'DRAFT' && made,
      content: <FoldGroup label="About the clip">

              <Fold id="review-history" title="Review history" defaultOpen wrong={shown.approvalStatus === 'DRAFT' && made} summary={shown.approvalStatus === 'DRAFT' && made ? 'Someone asked for changes' : 'Decisions, notes and edits'}>
                <ReviewHistory clipId={id} refreshKey={`${clip?.approvalStatus}:${shown.currentVersion ?? 1}:${versions.length}`} />
              </Fold>
              <Fold id="transcript" title="Transcript" summary={shown.transcript}>
                <div className="space-y-3 p-5 text-sm">
                  <p className="max-h-72 overflow-y-auto leading-relaxed">{shown.transcript || 'Nothing is said in this clip.'}</p>
                  <p className="flex flex-wrap gap-x-4 gap-y-1 border-t border-border pt-3 text-xs text-muted-foreground">
                    <a className="text-foreground underline underline-offset-4 hover:no-underline" href={shown.sourceUrl} target="_blank" rel="noreferrer">Open the source video</a>
                    <span>{humanize(shown.layout)}</span>
                  </p>
                </div>
              </Fold>
              {made && waits && canReview && !shown.archivedAt && (
                <Fold id="approval-link" title="Client approval link" summary="Let a client approve without an account">
                  <ApprovalLinkPanel clipId={id} />
                </Fold>
              )}
              {made && (
                <Fold id="share" title="Share link and project files" summary={shown.shareToken ? 'The link is on' : 'The link is off'}>
                  <ShareLinkPanel clipId={id} shareToken={shown.shareToken} canShare={canReview || canEdit} onChanged={() => void load()} />
                  {shown.outputMp4Path && <div className="border-t border-border p-5"><TimelineExport clipId={id} /></div>}
                </Fold>
              )}
                  </FoldGroup>,
    },
  ];

  return (
    <AppShell wide
      title={clip?.title ?? 'Clip'}
      subtitle={clip ? `${clip.creator?.displayName ?? 'Creator'} · ${clock(clip.durationSec)}` : undefined}
      breadcrumb={[{ label: 'Create' }, { label: 'Clips', href: '/clips' }]}
      actions={shown && (made || canReview) && (
        <div className="flex items-center gap-2">
          {made && shown.outputMp4Path && (
            <Button size="sm" variant="ghost" onClick={() => void download({ id })} disabled={busyIds.has(`dl:${id}`)}>
              {busyIds.has(`dl:${id}`) ? <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Download aria-hidden className="h-3.5 w-3.5" />} Download
            </Button>
          )}
          {canReview && !shown.archivedAt && !waits && !['PENDING', 'QUEUED', 'RUNNING'].includes(shown.executionStatus) && (
            <Button size="sm" variant="ghost" onClick={() => void setArchived(true)} disabled={busy}>
              <Archive aria-hidden className="h-3.5 w-3.5" /> {working === 'archive' ? 'Archiving…' : 'Archive'}
            </Button>
          )}
          {canReview && canEdit && !['PENDING', 'QUEUED', 'RUNNING'].includes(shown.executionStatus) && (
            <Button size="sm" variant="ghost" onClick={() => void deleteClip()} disabled={busy}>
              <Trash2 aria-hidden className="h-3.5 w-3.5" /> {working === 'delete' ? 'Deleting…' : 'Delete'}
            </Button>
          )}
        </div>
      )}
    >
      {loadError && (
        <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 text-sm">
          <span>{loadError}</span>
          {loadError === CLIP_MISSING ? (
            <Button variant="outline" asChild><Link href="/clips">All clips</Link></Button>
          ) : (
            <Button variant="outline" onClick={() => void load()}>Try again</Button>
          )}
        </div>
      )}
      {(!shown || !video || !state) ? !loadError && (
        <SkeletonRegion label="Loading the clip" className="grid gap-6 lg:grid-cols-12">
          <Skeleton className="mx-auto aspect-[9/16] w-full max-w-xs rounded-lg lg:col-span-5 lg:max-w-sm" />
          <div className="space-y-6 lg:col-span-7">
            <Skeleton className="h-44 w-full rounded-lg" />
            <SkeletonLines lines={5} />
          </div>
        </SkeletonRegion>
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          {/* The video stays in view on wide screens while the rest scrolls, so every check, style and title is
              judged against the picture. */}
          <div className={cn('min-w-0 space-y-3 [--player-h:46svh] lg:sticky lg:top-20 lg:self-start lg:[--player-h:calc(100vh-13rem)]', wide ? 'lg:col-span-7' : 'lg:col-span-5')}>
            {signedUrl ? (
              <VideoPlayer ref={playerRef} className="mx-auto block w-full rounded-lg bg-black" style={playerBox} playsInline src={signedUrl} poster={shown.thumbnailUrl ?? undefined}
                onPlay={() => recordClipEvent(token, id, 'PLAYED')} onEnded={() => clipWatched(workspace)}
                onError={() => renewLink(false)} onPlaying={() => { link.current.renewed = false; }}>
                {/* Off by default: captions are already burned into the video. The track gives screen
                    readers, transcript tools and viewers who prefer player-styled captions the same text. */}
                {captionTrack && <track kind="captions" src={captionTrack.url} srcLang={captionTrack.lang} label="Captions (text)" />}
              </VideoPlayer>
            ) : (
              <div className="relative mx-auto w-full overflow-hidden rounded-lg border border-border bg-black" style={playerBox}>
                <Thumbnail src={shown.sourceVideo?.thumbnailUrl ?? null} className="h-full w-full rounded-none object-cover opacity-30" />
                <p className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm font-medium text-white">
                  {made ? (mediaError ? 'The video could not be loaded.' : media ? 'There is no video to play.' : 'Loading the clip…') : 'The clip plays here when it is made.'}
                </p>
              </div>
            )}
            {mediaError && (
              <div role="alert" className="flex items-center justify-center gap-3 text-sm">
                <span>The video could not be loaded.</span>
                <Button variant="outline" onClick={() => renewLink(true)}>Try again</Button>
              </div>
            )}
            {versionPending && (
              <p role="status" className="flex items-center justify-center gap-2 text-center text-xs text-muted-foreground">
                <Loader2 aria-hidden className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none" /> A new version is being made. It replaces this one when it is ready.
              </p>
            )}
          </div>

          <div className={cn('min-w-0 space-y-4', wide ? 'lg:col-span-5' : 'lg:col-span-7')}>
            {clip?.series && <SeriesPanel clip={clip} onChanged={load} />}
            <ClipActions clip={video} busy={busy} canReview={canReview} canSchedule={canSchedule} nextLabel={nextLabel}
              onApprove={approveWithUndo} onPost={() => setPosting(true)} onNext={() => undefined}
              page={{
                heading: pageHeading(shown, media?.storageMode),
                words: pageWords(shown, { ...rights, storageMode: media?.storageMode, postAt: fromLocalInput(postAt) }),
                steps: !['fix', 'closed'].includes(state) && !upload && !shown.archivedAt,
                main: mainButton(shown),
                beside: besideButtons(shown),
                more: askable && (
                  <ReviewOptions note={note} onNote={setNote} postAt={postAt} onPostAt={action === 'approve' ? setPostAt : undefined} busy={busy}
                    onAskForChanges={() => void decide('CHANGES_REQUESTED')} onApproveOnly={action === 'pick-accounts' && waits ? approveWithUndo : undefined} />
                ),
              }} />

            <WhereItPosts clip={shown} canConnect={member && action !== 'sign-in'} canSchedule={canSchedule && change === null} onAdd={canAddAccounts ? () => setPosting(true) : undefined} onSaved={load} />

            <ClipTabs label="Clip details" tabs={tabs} />
          </div>
        </div>
      )}
      {posting && clip && <PostClipDialog clip={clip} note={note} open onClose={() => setPosting(false)} onDone={load} />}
      {confirmDialog}
    </AppShell>
  );
}
