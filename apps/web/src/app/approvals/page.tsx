'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { CalendarDays, Inbox, PartyPopper, Plus, Radio } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { AutopilotButton } from '@/components/AutopilotButton';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { approvalToast, bulkApprovalToast, isPlainApproval } from '@/lib/approval-toast';
import { apiRequest, type BulkClipResult, type ClipListItem, type ClipSummary, type SocialAccount } from '@/lib/saas-types';
import { dropMediaUrl, getMediaUrl, peekMediaUrl, prefetchMediaUrls } from '@/lib/media-url-cache';
import {
  batchSlots, editReturnUrl, keyAction, nextBatchIds, noticeFor, orderDestinationChunks, paceMinutes, rangeSelect,
  restoreAt, shouldIgnoreKey, type KeyAction, type KeyContext, type ReviewDecision, type SendRequest, type SessionDecision,
} from '@/lib/review-queue';
import { PostClipDialog } from '@/components/clips/PostClipDialog';
import { needsAccountPick } from '@/lib/approve-path';
import { homeFor } from '@/lib/active-workspace';
import { PipelineList } from '@/components/PipelineStatus';
import { ReviewCard, type ClipDestinations } from '@/components/clips/ReviewCard';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';
import { PageStack, Section } from '@/components/ui/section';
import { QueueClear } from '@/components/momentum/SessionReel';
import { useMilestones } from '@/components/momentum/useMilestones';
import { StagePlayer, type StagePlayerHandle } from '@/components/review/StagePlayer';
import { DecisionRail, RAIL_EDIT_ID, RAIL_PROBLEMS_ID, UndoStrip } from '@/components/review/DecisionRail';
import { UpNextHeading, UpNextList } from '@/components/review/UpNextList';
import { BulkBar, type BulkArmed } from '@/components/review/BulkBar';
import { MobileDecisionBar } from '@/components/review/MobileDecisionBar';
import { BatchRuler } from '@/components/review/BatchRuler';
import { BatchSlate } from '@/components/review/BatchSlate';
import { KeyHelpDialog } from '@/components/review/KeyHelpDialog';
import { NoticeLine, RefreshErrorLine } from '@/components/review/NoticeLine';
import { Kbd } from '@/components/review/Kbd';
import { usePendingDecision } from '@/components/review/usePendingDecision';
import { readReviewSession, useReviewSession, useReviewStats, type ReviewSessionSnapshot } from '@/components/review/useReviewSession';
import { cn } from '@/lib/utils';

interface Speed {
  firstClipMinutes: number | null; firstClipCount: number;
  approveMinutes: number | null; approveCount: number;
  postMinutes: number | null; postCount: number;
}

/** The bulk endpoint takes at most this many clips per request. */
const BULK_CHUNK = 100;
/** The destinations check takes this many clips per request; the current clip's chunk goes first. */
const DESTINATIONS_CHUNK = 50;
/** Rows rendered at first and added each time the reviewer reaches the end; also the size of one batch. */
const PAGE = 20;
/**
 * After a single approve or reject, the list is read again this long after the last one, not after each: a
 * reviewer working with A and R makes several decisions in that time, and each clip already left the list.
 */
const RELOAD_AFTER_DECISIONS_MS = 2_000;
/**
 * How long a single decision waits before it is sent, so Z can take it back with nothing sent. Setting it to 0
 * turns undo off and sends at once (the behaviour before undo, and the kill switch if delayed sends cause trouble).
 */
const UNDO_MS = 5_000;
/** How long a "nothing happened" line stays, and the shorter line after a decision is sent. */
const STATUS_MS = 3_000;
const SENT_LINE_MS = 2_000;

/** Minutes as the largest unit that reads well: 40 min, 3.5 h, 2 days. */
function duration(minutes: number) {
  if (minutes < 1) return 'under a minute';
  if (minutes < 90) return `${Math.round(minutes)} min`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 6) / 10} h`;
  return `${Math.round(minutes / 144) / 10} days`;
}

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A media query as state. Before the browser answers it reads as `fallback` (desktop), so the stage does not flash. */
function useMediaQuery(query: string, fallback: boolean) {
  return useSyncExternalStore(
    (notify) => {
      const media = window.matchMedia(query);
      media.addEventListener('change', notify);
      return () => media.removeEventListener('change', notify);
    },
    () => window.matchMedia(query).matches,
    () => fallback,
  );
}

// useSearchParams needs a Suspense boundary for the static build.
export default function ApprovalsQueuePage() {
  return <Suspense fallback={null}><ApprovalsQueue /></Suspense>;
}

function ApprovalsQueue() {
  const { token, notify, permissions, workspace, workspaceRole } = useAuth();
  const router = useRouter();
  const canReview = permissions.includes('clip.review');
  const canEdit = permissions.includes('clip.edit');
  const canSchedule = permissions.includes('post.schedule');
  const params = useSearchParams();
  // `?recording=<id>` (from "Review" on a recording still being clipped) shows only that recording's clips.
  const recording = params.get('recording');
  // `?layout=list` keeps the old one-card-per-clip list for one release, as a way back if the stage misbehaves.
  const layout: 'stage' | 'list' = params.get('layout') === 'list' ? 'list' : 'stage';
  const stage = layout === 'stage';
  // `?at=<id>` comes back from the editor: the reviewer returns to the clip they left from.
  const atParam = params.get('at');
  // The list layout keeps its old behaviour: every decision is sent at once.
  const undoMs = stage ? UNDO_MS : 0;
  const workspaceId = workspace?.id ?? null;

  const isMd = useMediaQuery('(min-width: 768px)', true);
  const isXl = useMediaQuery('(min-width: 1280px)', true);

  const [destinations, setDestinations] = useState<Record<string, ClipDestinations>>({});
  // Clips whose destination check failed: the rail says so instead of "checking" forever.
  const [destError, setDestError] = useState<Set<string>>(new Set());
  const [speed, setSpeed] = useState<Speed | null>(null);
  const [clips, setClips] = useState<ClipListItem[]>([]);
  // How many rows are on the page; Select all, the counts and Approve all still use every waiting clip.
  const [shown, setShown] = useState(PAGE);
  // Whether the workspace has made any clip yet: "All caught up" only means something once it has.
  const [anyClips, setAnyClips] = useState(true);
  // The summary's waiting count, known before the list itself arrives, so the subtitle is right at once.
  const [waitingCount, setWaitingCount] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectMode, setSelectMode] = useState(false);
  // The reviewer chose "Select all {N} that pass their checks": the selection covers clips not shown yet.
  const [allScope, setAllScope] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  // Clips in a group decision on its way: their rows say "Saving" until the list is read again.
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const [armed, setArmed] = useState<BulkArmed>(null);
  // Connected posting accounts; when there are none, approving says where to connect one.
  const [accountCount, setAccountCount] = useState<number | null>(null);
  const [connectHint, setConnectHint] = useState(false);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  // A reload failed while clips are on screen: a slim line, and the stage keeps working on what was loaded.
  const [refreshError, setRefreshError] = useState(false);
  // Clips whose decision is waiting or on its way to the server: load() must not bring one back too early.
  const inFlight = useRef<Set<string>>(new Set());
  // Clips a group decision settled, with the load number current when it did. Each stays out of the list until a
  // load that started after that point succeeds: an older or failed read could otherwise show it as waiting again.
  const bulkSettled = useRef<Map<string, number>>(new Map());
  // The workspace's approved and posted counts, for milestone toasts (first clip approved, 25 approved...).
  const [milestones, setMilestones] = useState<{ approved: number; posted: number } | null>(null);
  // Counts read while a decision waits in the undo window are held back, so a milestone never celebrates a
  // decision that might still be undone; they apply once the slot is empty.
  const deferredMilestones = useRef<{ approved: number; posted: number } | null>(null);
  // Only the newest load may change the list: an older answer arriving late would bring back decided clips.
  const loadSeq = useRef(0);
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  // This sitting: each decision in order (the pending one included, so the ruler and slate count it).
  const [decisions, setDecisions] = useState<SessionDecision[]>([]);
  const [sessionStart, setSessionStart] = useState<number | null>(null);
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [gaps, setGaps] = useState<number[]>([]);
  useMilestones(milestones);

  // The clip on the stage. Keys and the lime button always act on this, never on whatever has focus.
  const [currentId, setCurrentId] = useState<string | null>(null);
  // Bumped when a change of clip should also move focus to the stage (keys, clicks), not on a background reload.
  const [focusTick, setFocusTick] = useState(0);
  const [batchIndex, setBatchIndex] = useState(0);
  const [batchIds, setBatchIds] = useState<string[]>([]);
  const [slate, setSlate] = useState(false);
  const [slateSeconds, setSlateSeconds] = useState(0);
  const [helpOpen, setHelpOpen] = useState(false);
  const [showReasons, setShowReasons] = useState(false);
  const [flashProblems, setFlashProblems] = useState(0);
  const [statusLine, setStatusLine] = useState<string | null>(null);
  const statusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [liveText, setLiveText] = useState('');
  const [fixingId, setFixingId] = useState<string | null>(null);
  // The clip whose accounts are being picked: approving it alone would post nothing.
  const [posting, setPosting] = useState<ClipListItem | null>(null);
  // Approved clips kept until the server answers, so "Pick accounts" can still open for one that went nowhere.
  const sentClips = useRef<Map<string, ClipListItem>>(new Map());
  const [muted, setMuted] = useState(true);
  const lastToggled = useRef<string | null>(null);
  const [mediaFor, setMediaFor] = useState<{ id: string; url: string | null; state: 'loading' | 'ready' | 'none' } | null>(null);
  const [nextUrl, setNextUrl] = useState<string | null>(null);

  const playerRef = useRef<StagePlayerHandle>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const clipsRef = useRef(clips);
  clipsRef.current = clips;
  const currentRef = useRef(currentId);
  currentRef.current = currentId;

  // Session restore (6.9): read once the workspace is known; the first clip is picked only after that.
  const restored = useRef<ReviewSessionSnapshot | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  // State, not a ref: the effect that keeps a current clip must not run in the same commit as the first pick,
  // or it would replace the restored batch and the `?at=` clip with the first 20 clips.
  const [started, setStarted] = useState(false);
  useEffect(() => {
    if (sessionReady || !workspaceId) return;
    const kept = readReviewSession(workspaceId);
    // A sitting kept from the other layout is not carried over: the two count batches differently.
    if (kept && kept.layout === layout) {
      restored.current = kept;
      setDecisions(kept.decisions);
      setSessionStart(kept.sessionStart);
    }
    setSessionReady(true);
  }, [workspaceId, sessionReady, layout]);

  const stats = useReviewStats(workspaceId, layout);

  const showStatus = useCallback((text: string, ms = STATUS_MS) => {
    if (statusTimer.current) clearTimeout(statusTimer.current);
    setStatusLine(text);
    setLiveText(text);
    statusTimer.current = setTimeout(() => { statusTimer.current = null; setStatusLine(null); }, ms);
  }, []);

  const applyDeferredMilestones = () => {
    if (deferredMilestones.current && !pendingApi.pendingRef.current) {
      setMilestones(deferredMilestones.current);
      deferredMilestones.current = null;
    }
  };

  const load = useCallback(async () => {
    if (!token) return;
    // A load now replaces any reload still waiting after a decision.
    if (reloadTimer.current) { clearTimeout(reloadTimer.current); reloadTimer.current = null; }
    const seq = ++loadSeq.current;
    // The summary is read alongside the list but applied as soon as it lands, so the subtitle can say how many
    // clips wait before the (larger) list arrives.
    const summary = apiRequest<ClipSummary>('/api/v1/clips/summary', { token }).then((summaryRes) => {
      if (seq !== loadSeq.current || !summaryRes.ok || !summaryRes.json.data) return;
      const data = summaryRes.json.data;
      setAnyClips(data.total > 0);
      setWaitingCount(data.awaitingReview);
      const counts = { approved: data.approved, posted: data.posted };
      if (pendingApiRef.current?.pendingRef.current) deferredMilestones.current = counts;
      else setMilestones(counts);
    });
    // Only the clips waiting for a person (finished, awaiting approval or flagged, not archived), in review order,
    // in the light list shape.
    const queuePath = `/api/v1/clips?view=list&queue=review${recording ? `&sourceVideoId=${encodeURIComponent(recording)}` : ''}`;
    const res = await apiRequest<ClipListItem[]>(queuePath, { token });
    if (seq !== loadSeq.current) return;
    if (!res.ok || !res.json.data) {
      // With clips already on screen the reviewer keeps working; with none, the full error panel shows.
      if (clipsRef.current.length > 0) setRefreshError(true);
      else setLoadState('error');
      await summary;
      return;
    }
    const waiting = res.json.data.filter((c) => !inFlight.current.has(c.id) && !bulkSettled.current.has(c.id));
    // This read began after those group decisions were saved, so from here the server's answer covers them.
    for (const [id, at] of bulkSettled.current) if (seq > at) bulkSettled.current.delete(id);
    setClips(waiting);
    setRefreshError(false);
    setLoadState('ready');
    // Keep only selections that are still waiting.
    setSelected((prev) => new Set([...prev].filter((id) => waiting.some((c) => c.id === id))));
    // Where each clip can post, checked the way the publishing step will. The current clip's chunk goes first and
    // the rest follow once it lands; each answer is merged in, so a reload never blanks the rail.
    const chunks = orderDestinationChunks(waiting.map((c) => c.id), currentRef.current, DESTINATIONS_CHUNK);
    const check = async (ids: string[]) => {
      const where = await apiRequest<ClipDestinations[]>(`/api/v1/clips/destinations?ids=${ids.join(',')}`, { token });
      if (seq !== loadSeq.current) return;
      if (where.ok && where.json.data) {
        const rows = where.json.data;
        setDestinations((prev) => {
          const next = { ...prev };
          for (const row of rows) next[row.clipId] = row;
          return next;
        });
        setDestError((prev) => {
          if (!ids.some((id) => prev.has(id))) return prev;
          const next = new Set(prev);
          for (const id of ids) next.delete(id);
          return next;
        });
      } else {
        setDestError((prev) => new Set([...prev, ...ids]));
      }
    };
    if (chunks[0]) {
      await check(chunks[0]);
      if (seq === loadSeq.current) await Promise.all(chunks.slice(1).map(check));
    }
    await summary;
  }, [token, recording]);

  useEffect(() => {
    void load();
  }, [load]);

  // A different recording filter starts again from the first rows.
  useEffect(() => { setShown(PAGE); }, [recording]);

  // No reload may fire after the page is left.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (reloadTimer.current) clearTimeout(reloadTimer.current);
      if (statusTimer.current) clearTimeout(statusTimer.current);
    };
  }, []);

  /** Reads the list again once decisions stop for a moment; each decided clip already left the list. */
  const reloadSoon = () => {
    if (!mounted.current) return;
    // A load already on its way may have read the queue before this decision was saved, so its answer could put
    // the decided clip back: it is dropped, and the reload below reads the queue afresh.
    loadSeq.current += 1;
    if (reloadTimer.current) clearTimeout(reloadTimer.current);
    reloadTimer.current = setTimeout(() => { reloadTimer.current = null; void load(); }, RELOAD_AFTER_DECISIONS_MS);
  };

  useEffect(() => {
    if (!token) return;
    void apiRequest<Speed>('/api/v1/pipeline/speed', { token }).then((res) => setSpeed(res.ok ? res.json.data ?? null : null));
  }, [token]);

  useEffect(() => {
    if (!token) return;
    void apiRequest<SocialAccount[]>('/api/v1/social-accounts', { token, cache: true })
      .then((res) => setAccountCount(res.ok ? res.json.data?.length ?? 0 : null))
      .catch(() => setAccountCount(null));
  }, [token]);

  // Toasts on this page stay clear of the phone's decision bar, and from xl up move to the bottom left, away from
  // the rail and the list (globals.css reads the attribute). Both are undone when the page is left.
  useEffect(() => {
    if (!stage) return;
    const root = document.documentElement;
    const media = window.matchMedia('(min-width: 768px)');
    const apply = () => root.style.setProperty('--toast-offset', media.matches ? '0px' : 'calc(5rem + env(safe-area-inset-bottom))');
    apply();
    media.addEventListener('change', apply);
    root.setAttribute('data-toast-side', 'left');
    return () => {
      media.removeEventListener('change', apply);
      root.style.removeProperty('--toast-offset');
      root.removeAttribute('data-toast-side');
    };
  }, [stage]);

  /** After an approval, point to Social accounts when nothing is connected yet. Approving is never blocked. */
  const afterApprove = () => {
    if (accountCount === 0) setConnectHint(true);
  };

  const dropDecision = (id: string) => setDecisions((prev) => prev.filter((d) => d.id !== id));

  /** Sends one decision. Runs when the undo window ends, or at once when something flushes it. */
  const sendDecision = (request: SendRequest) => {
    void (async () => {
      const res = await apiRequest<{ publishedPosts?: unknown[]; tiktokInboxPosts?: unknown[]; heldPosts?: unknown[] }>(
        `/api/v1/clips/${request.id}/decision`,
        { method: 'POST', token, body: { decision: request.decision }, keepalive: request.keepalive },
      );
      inFlight.current.delete(request.id);
      const sentClip = sentClips.current.get(request.id);
      sentClips.current.delete(request.id);
      if (res.ok) {
        if (request.decision === 'APPROVED') {
          afterApprove();
          const published = res.json.data?.publishedPosts?.length ?? 0;
          const inbox = res.json.data?.tiktokInboxPosts?.length ?? 0;
          const held = res.json.data?.heldPosts?.length ?? 0;
          // A plain "posting to N accounts" is said in the rail's own line; anything needing more words is a toast.
          if (stage && isPlainApproval(published, inbox, held)) showStatus(`Approved. Posting to ${published} ${published === 1 ? 'account' : 'accounts'}.`, SENT_LINE_MS);
          else if (published + inbox + held === 0 && sentClip && canSchedule && mounted.current && needsAccountPick(sentClip.publishPosts, destinations[request.id]?.total ?? 0)) {
            // Approved before its accounts were checked, or on purpose without any: the picker is one press away.
            notify('Approved, but not set to post anywhere.', 'info', { label: 'Pick accounts', onClick: () => setPosting({ ...sentClip, approvalStatus: 'APPROVED' }) });
          } else notify(approvalToast(published, inbox, held), 'success');
        } else if (stage) {
          showStatus('Clip rejected.', SENT_LINE_MS);
        } else {
          notify('Clip rejected.', 'success');
        }
        reloadSoon();
      } else {
        dropDecision(request.id);
        stats.noteError();
        const message = typeof res.json.error === 'string' ? res.json.error : null;
        if (res.status === 409 || message?.includes('no longer waiting')) {
          // Someone else decided it first: that is final, so the clip is not put back.
          notify('Someone already decided this clip.', 'error');
          reloadSoon();
        } else {
          // A refused decision reloads at once so the clip comes back.
          notify(message ?? 'Could not save your decision. Try again.', 'error');
          if (mounted.current) void load();
        }
      }
      applyDeferredMilestones();
    })();
  };

  const pendingApi = usePendingDecision({
    undoMs,
    send: sendDecision,
    onRestore: ({ clip, index, id }) => {
      inFlight.current.delete(id);
      sentClips.current.delete(id);
      setClips((prev) => restoreAt(prev, clip, index));
      dropDecision(id);
      setSlate(false);
      pick(id, { focus: true, keepBatch: true });
      stats.noteUndo();
      showStatus(`Undone. ${clip.title} is back.`);
      applyDeferredMilestones();
    },
  });
  // load() is memoised without the hook in its dependencies; it reads the slot through this ref.
  const pendingApiRef = useRef(pendingApi);
  pendingApiRef.current = pendingApi;
  const pending = pendingApi.pending;

  // Clips the stage can show: a clip saving in a group decision is skipped.
  const visible = useMemo(() => clips.filter((c) => !saving.has(c.id)), [clips, saving]);
  const current = visible.find((c) => c.id === currentId) ?? null;

  /** Makes a clip current. A clip outside the batch starts a new batch from it, so the ruler always holds it. */
  function pick(id: string | null, opts: { focus?: boolean; keepBatch?: boolean } = {}) {
    setCurrentId(id);
    if (id && stage && !opts.keepBatch && !batchIds.includes(id)) {
      const ids = clipsRef.current.map((c) => c.id);
      const at = ids.indexOf(id);
      if (at !== -1) {
        setBatchIds(ids.slice(at, at + PAGE));
        setBatchIndex((b) => b + 1);
      }
    }
    if (id) {
      const at = clipsRef.current.findIndex((c) => c.id === id);
      if (at >= 0) setShown((n) => (at >= n ? Math.max(n, at + PAGE) : n));
    }
    if (opts.focus) setFocusTick((t) => t + 1);
  }

  // The first clip once the list and the kept sitting are in: `?at=` from the editor, then the kept clip, then the
  // first one, silently.
  useEffect(() => {
    if (started || loadState !== 'ready' || (!sessionReady && workspaceId)) return;
    setStarted(true);
    const ids = clips.map((c) => c.id);
    const kept = restored.current;
    const first = (atParam && ids.includes(atParam) ? atParam : null)
      ?? (kept?.currentId && ids.includes(kept.currentId) ? kept.currentId : null)
      ?? ids[0] ?? null;
    if (kept && first && kept.batchIds.includes(first)) {
      setBatchIds(kept.batchIds);
      setBatchIndex(kept.batchIndex);
    } else if (first) {
      setBatchIds(ids.slice(ids.indexOf(first), ids.indexOf(first) + PAGE));
      setBatchIndex(kept ? kept.batchIndex + 1 : 0);
    }
    // The current clip must be rendered in the list after a restore.
    const at = first ? ids.indexOf(first) : 0;
    setShown((n) => Math.max(n, kept?.shown ?? 0, at >= n ? at + PAGE : 0));
    setCurrentId(first);
  }, [started, loadState, sessionReady, workspaceId, clips, atParam]);

  // Keeps a current clip after a reload, a group decision or a change of filter took the old one away.
  useEffect(() => {
    if (!started || slate) return;
    if (currentId && visible.some((c) => c.id === currentId)) return;
    if (visible.length === 0) { if (currentId !== null && !pending) setCurrentId(null); return; }
    const inBatch = batchIds.find((id) => visible.some((c) => c.id === id));
    if (inBatch && stage) { setCurrentId(inBatch); return; }
    if (stage) {
      // Nothing of the batch is left (decided in a group, or by someone else): the next batch starts quietly.
      const next = nextBatchIds(visible.map((c) => c.id), batchIds, PAGE);
      setBatchIds(next);
      if (batchIds.length) setBatchIndex((b) => b + 1);
      setCurrentId(next[0] ?? null);
    } else {
      setCurrentId(visible[0]!.id);
    }
  }, [started, visible, currentId, batchIds, slate, stage, pending]);

  // Focus follows the current clip when the reviewer moved it, and screen readers hear which clip is up.
  useEffect(() => {
    if (!focusTick) return;
    if (stage) {
      stageRef.current?.focus({ preventScroll: true });
    } else if (currentId) {
      const el = document.getElementById(`review-${currentId}`);
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
    }
  }, [focusTick]); // eslint-disable-line react-hooks/exhaustive-deps

  const batchPos = current ? batchIds.indexOf(current.id) + 1 : 0;
  const batchSize = batchIds.length;
  useEffect(() => {
    if (!current || !stage || batchPos === 0) return;
    setLiveText(`Clip ${batchPos} of ${batchSize}: ${current.title}`);
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // The stage's video: the current clip's link from the shared cache, and the next two finished clips fetched ahead
  // so J shows the next one at once.
  useEffect(() => {
    if (!stage || !current) { setMediaFor(null); setNextUrl(null); return; }
    const at = visible.indexOf(current);
    const ahead = visible.slice(at + 1).filter((c) => c.executionStatus === 'COMPLETED').slice(0, 2);
    if (current.executionStatus !== 'COMPLETED') {
      setMediaFor({ id: current.id, url: null, state: 'none' });
    } else {
      const kept = peekMediaUrl(current.id);
      setMediaFor({ id: current.id, url: kept, state: kept ? 'ready' : 'loading' });
      if (!kept) {
        void getMediaUrl(token, current.id).then((url) => {
          if (currentRef.current !== current.id) return;
          setMediaFor({ id: current.id, url, state: url ? 'ready' : 'none' });
        });
      }
    }
    setNextUrl(ahead[0] ? peekMediaUrl(ahead[0].id) : null);
    prefetchMediaUrls(token, ahead.map((c) => c.id));
    if (ahead[0]) {
      const nextId = ahead[0].id;
      void getMediaUrl(token, nextId).then((url) => { if (currentRef.current === current.id) setNextUrl(url); });
    }
  }, [current?.id, stage, token]); // eslint-disable-line react-hooks/exhaustive-deps

  // The clip whose link was already fetched again after a load error. One retry per visit to a clip: a second
  // failure means the file itself will not play, and asking again would loop.
  const mediaRetried = useRef<string | null>(null);
  useEffect(() => { if (mediaRetried.current !== current?.id) mediaRetried.current = null; }, [current?.id]);

  /**
   * The stage video failed to load. A kept link can be up to 10 minutes old and the server's links last 15, so a
   * clip left paused on the stage can outlive its link; the next range request is then refused. The kept link is
   * dropped and a new one fetched, and the player resumes from where it was.
   */
  const onMediaError = () => {
    const id = currentRef.current;
    if (!id || mediaRetried.current === id) return;
    mediaRetried.current = id;
    dropMediaUrl(id);
    void getMediaUrl(token, id).then((url) => {
      if (currentRef.current !== id) return;
      setMediaFor({ id, url, state: url ? 'ready' : 'none' });
    });
  };

  /**
   * Where the queue goes when a clip leaves it from the stage: the next clip of the batch, or the batch slate when
   * the next clip is outside the batch, or nothing when the queue is empty.
   */
  function moveOnFrom(id: string) {
    const ids = visible.map((c) => c.id);
    const at = ids.indexOf(id);
    const candidate = ids[at + 1] ?? ids[at - 1] ?? null;
    if (!candidate) { setCurrentId(null); return; }
    if (!stage || batchIds.includes(candidate)) { pick(candidate, { focus: true, keepBatch: true }); return; }
    setCurrentId(null);
    setSlateSeconds(sessionStart ? (Date.now() - sessionStart) / 1000 : 0);
    setSlate(true);
  }

  /**
   * "Approve & post", from the button or A. A clip with nowhere to go opens the account picker first, where one
   * confirm approves and posts it; every other clip is decided at once.
   */
  function approve(id: string) {
    const clip = clipsRef.current.find((c) => c.id === id);
    if (!clip || !canReview || bulkBusy || inFlight.current.has(id)) return;
    if (canSchedule && needsAccountPick(clip.publishPosts, destinations[id]?.total)) {
      // The clip must not go on talking behind the picker.
      stageRef.current?.querySelectorAll('video').forEach((video) => video.pause());
      setPosting(clip);
    }
    else decide(id, 'APPROVED');
  }

  /** The picker made the posts and, for a clip in review, approved it: it leaves the queue like any decision. */
  async function afterPosting(clip: ClipListItem) {
    if (clip.approvalStatus === 'APPROVED') return;
    if (currentRef.current === clip.id) moveOnFrom(clip.id);
    setClips((prev) => prev.filter((c) => c.id !== clip.id));
    setSelected((prev) => { if (!prev.has(clip.id)) return prev; const next = new Set(prev); next.delete(clip.id); return next; });
    const now = Date.now();
    setSessionStart((start) => start ?? now);
    setDecisions((prev) => [...prev.filter((d) => d.id !== clip.id), { id: clip.id, decision: 'APPROVED', at: now, batch: stage ? batchIndex : -1 }]);
    setGaps(stats.noteDecision());
    const [, kept] = await Promise.all([load(), apiRequest<{ approvalStatus: string }>(`/api/v1/clips/${clip.id}`, { token })]);
    // The approval itself was refused: the reload brings the clip back, so it does not count as decided.
    if (kept.ok && ['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(kept.json.data?.approvalStatus ?? '')) dropDecision(clip.id);
  }
  // The picker calls back after its requests, so it reads the page as it is by then.
  const afterPostingRef = useRef(afterPosting);
  afterPostingRef.current = afterPosting;

  /** Approve or reject one clip: it leaves at once, and is sent after the undo window (at once in the list layout). */
  function decide(id: string, decision: ReviewDecision) {
    if (!token || !canReview || inFlight.current.has(id) || bulkBusy) return;
    const index = clipsRef.current.findIndex((c) => c.id === id);
    const clip = clipsRef.current[index];
    if (!clip) return;
    moveOnFrom(id);
    inFlight.current.add(id);
    if (decision === 'APPROVED') sentClips.current.set(id, clip);
    setClips((prev) => prev.filter((c) => c.id !== id));
    setSelected((prev) => { if (!prev.has(id)) return prev; const next = new Set(prev); next.delete(id); return next; });
    const now = Date.now();
    setSessionStart((start) => start ?? now);
    setDecisions((prev) => [...prev.filter((d) => d.id !== id), { id, decision, at: now, batch: stage ? batchIndex : -1 }]);
    setGaps(stats.noteDecision());
    pendingApi.decide({ id, decision, clip, index });
  }

  /** Approve or reject clips in requests of up to 100, the most the endpoint takes at once. */
  async function decideMany(action: 'APPROVE' | 'REJECT', ids: string[]) {
    if (!token || bulkBusy || ids.length === 0) return;
    // A single decision still in its undo window goes out first, so the two never cross.
    pendingApi.flush('bulk');
    setBulkBusy(true);
    setSaving(new Set(ids));
    let succeeded = 0;
    let failed = 0;
    let firstError: string | null = null;
    let totals: { published: number; tiktokInbox: number; held: number } | undefined = { published: 0, tiktokInbox: 0, held: 0 };
    const decided: string[] = [];
    for (let i = 0; i < ids.length; i += BULK_CHUNK) {
      const chunk = ids.slice(i, i + BULK_CHUNK);
      const res = await apiRequest<BulkClipResult>('/api/v1/clips/bulk', { method: 'POST', token, body: { action, clipIds: chunk } });
      if (!res.ok || !res.json.data) {
        // Stop at the first refused request (for example the rate limit); the rest stay waiting.
        failed += ids.length - i;
        firstError ??= typeof res.json.error === 'string' ? res.json.error : 'Could not save your decisions. Try again.';
        break;
      }
      const data = res.json.data;
      succeeded += data.succeeded;
      failed += data.failed;
      firstError ??= data.results.find((r) => !r.ok)?.error ?? null;
      decided.push(...data.results.filter((r) => r.ok).map((r) => r.clipId));
      // An older server sends no totals: then the toast just counts clips.
      totals = totals && data.totals
        ? { published: totals.published + data.totals.published, tiktokInbox: totals.tiktokInbox + data.totals.tiktokInbox, held: totals.held + data.totals.held }
        : undefined;
    }
    setBulkBusy(false);
    setArmed(null);
    const decision: ReviewDecision = action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    if (decided.length) {
      const now = Date.now();
      setSessionStart((start) => start ?? now);
      setDecisions((prev) => [...prev, ...decided.map((id) => ({ id, decision, at: now, batch: -1 }))]);
    }
    if (action === 'APPROVE' && succeeded > 0) afterApprove();
    const verb = action === 'APPROVE' ? 'Approved' : 'Rejected';
    if (failed === 0) {
      notify(action === 'APPROVE' ? bulkApprovalToast(succeeded, totals) : `Rejected ${succeeded} ${succeeded === 1 ? 'clip' : 'clips'}.`, 'success');
    } else if (succeeded === 0) {
      notify(firstError ?? 'Could not save your decisions. Try again.', 'error');
    } else {
      notify(`${verb} ${succeeded}. ${failed} not changed: ${firstError ?? 'Some clips could not be decided.'}`, 'error');
    }
    setSelected(new Set());
    setAllScope(false);
    // Clips the server decided leave the list now rather than when the reload lands: that reload can be dropped
    // (a single decision sent meanwhile starts a newer one) or can fail, and once the saving marks are cleared
    // they would show as waiting again and could come onto the stage. Clips not decided stay and come back.
    if (decided.length) {
      const mark = loadSeq.current;
      for (const id of decided) bulkSettled.current.set(id, mark);
      const gone = new Set(decided);
      setClips((prev) => prev.filter((c) => !gone.has(c.id)));
    }
    await load();
    setSaving(new Set());
  }

  /** Fix automatically: the server re-renders the clip to pass its checks; it comes back to the queue when ready. */
  async function fix(id: string) {
    if (!token || fixingId) return;
    setFixingId(id);
    const res = await apiRequest(`/api/v1/clips/${id}/fix-checks`, { method: 'POST', token });
    setFixingId(null);
    if (res.ok) {
      notify('Fixing this clip. It comes back here when it is ready.', 'success');
      moveOnFrom(id);
      setClips((prev) => prev.filter((c) => c.id !== id));
      reloadSoon();
    } else if (res.status === 409) {
      showStatus('This one needs a fix in the editor.');
      requestAnimationFrame(() => document.getElementById(RAIL_EDIT_ID)?.focus());
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not start the fix. Try again.', 'error');
    }
  }

  /** "Next 20 clips" on the batch slate. */
  function startNextBatch() {
    const ids = visible.map((c) => c.id);
    const next = nextBatchIds(ids, batchIds, PAGE);
    setBatchIds(next);
    setBatchIndex((b) => b + 1);
    setSlate(false);
    pick(next[0] ?? null, { focus: true, keepBatch: true });
  }

  const selectable = useCallback((c: ClipListItem) => c.compliancePassed && !bulkBusy && !saving.has(c.id), [bulkBusy, saving]);
  const passing = clips.filter((c) => c.compliancePassed);
  const shownPassing = clips.slice(0, shown).filter((c) => c.compliancePassed);
  const allShownSelected = shownPassing.length > 0 && shownPassing.every((c) => selected.has(c.id));

  /** Ticks or unticks one clip; with Shift, every clip that may be selected between the last ticked one and this. */
  function toggle(id: string, shift: boolean) {
    // Changing the selection puts away any armed confirm (it named a different number of clips).
    setArmed(null);
    setAllScope(false);
    if (shift) {
      const ids = clips.map((c) => c.id);
      const range = rangeSelect(ids, lastToggled.current, id, (x) => {
        const c = clips.find((clip) => clip.id === x);
        return !!c && selectable(c);
      });
      setSelected((prev) => new Set([...prev, ...range]));
    } else {
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
      });
    }
    lastToggled.current = id;
  }

  // Clips whose creator has no posting rule (with accounts connected): counted once for a single notice.
  const noRule = useMemo(() => {
    const waiting = clips.filter((c) => destinations[c.id]?.total === 0);
    return { count: waiting.length, creators: [...new Set(waiting.map((c) => c.creator?.displayName).filter((n): n is string => !!n))] };
  }, [clips, destinations]);
  const notice = noticeFor({ accountCount, noRule, connectHint, hasClips: clips.length > 0 });

  const editHref = (id: string) => editReturnUrl(id, recording, layout === 'list' ? 'list' : null);

  /** Before leaving for the editor or a clip page, a decision in its undo window is sent. */
  const beforeNavigate = () => pendingApi.flush('navigate');

  const run = (action: KeyAction) => {
    switch (action.type) {
      case 'move': pick(action.id, { focus: true, keepBatch: true }); break;
      case 'grow': setShown((n) => Math.max(n, clips.findIndex((c) => c.id === action.id) + PAGE)); pick(action.id, { focus: true, keepBatch: true }); break;
      case 'slate': setSlateSeconds(sessionStart ? (Date.now() - sessionStart) / 1000 : 0); setCurrentId(null); setSlate(true); break;
      case 'nextBatch': startNextBatch(); break;
      case 'approve': approve(action.id); break;
      case 'reject': decide(action.id, 'REJECTED'); break;
      case 'edit': beforeNavigate(); router.push(editHref(action.id)); break;
      case 'fix': void fix(action.id); break;
      case 'undo': if (!pendingApi.undo()) showStatus('Nothing to undo.'); break;
      case 'select': {
        setSelectMode(true);
        if (action.id) {
          if (action.range) {
            const ids = clips.map((c) => c.id);
            const range = rangeSelect(ids, lastToggled.current, action.id, (x) => { const c = clips.find((clip) => clip.id === x); return !!c && selectable(c); });
            setArmed(null);
            setSelected((prev) => new Set([...prev, ...range]));
            lastToggled.current = action.id;
          } else {
            toggle(action.id, false);
          }
        }
        break;
      }
      case 'open': beforeNavigate(); router.push(`/clips/${action.id}`); break;
      case 'reasons': setShowReasons((v) => !v); break;
      case 'help': setHelpOpen(true); break;
      case 'play': playerRef.current?.toggle(); break;
      case 'mute': playerRef.current?.toggleMute(); break;
      case 'seek': playerRef.current?.seek(action.delta); break;
      case 'closeHelp': setHelpOpen(false); break;
      case 'disarm': setArmed(null); break;
      case 'clearSelection': setSelected(new Set()); setAllScope(false); break;
      case 'leaveSelect': setSelectMode(false); setAllScope(false); break;
      case 'noop':
        if (action.reason === 'failed') {
          setFlashProblems((n) => n + 1);
          showStatus('This clip failed its brand check. Press F to fix it or E to edit it.');
        } else if (action.reason === 'busy') showStatus('Wait for the group decision to finish.');
        else if (action.reason === 'nothingToFix') showStatus('Nothing to fix on this clip.');
        else if (action.reason === 'nothingToUndo') showStatus('Nothing to undo.');
        else showStatus('Still being made');
        break;
    }
  };

  // The key handler is bound once and reads the page through these refs, so it can never act on a stale list or a
  // clip that is no longer on the stage.
  const keyState = useRef<{ ctx: Omit<KeyContext, 'focusInQueue' | 'focusInPlayer'>; run: (a: KeyAction) => void; hasClips: boolean; blocked: boolean } | null>(null);
  keyState.current = {
    ctx: {
      clips: visible, currentId, shown, batchIds: stage ? batchIds : null, canReview, canEdit, bulkBusy,
      hasPending: !!pending, slate: stage && slate, helpOpen, armed: armed !== null, selectMode, selectedCount: selected.size,
    },
    run,
    hasClips: clips.length > 0 || !!pending,
    // With the picker open no key may decide the clip behind it, even when nothing in the picker has focus.
    blocked: posting !== null,
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const state = keyState.current;
      if (!state || state.blocked || shouldIgnoreKey(event)) return;
      const target = event.target as HTMLElement | null;
      const focusInQueue = !!target?.closest?.('#review-stage, #approval-queue');
      const focusInPlayer = !!target?.closest?.('[data-review-player]');
      const action = keyAction(event, { ...state.ctx, focusInQueue, focusInPlayer });
      if (!action) return;
      // A and R with nothing waiting stay silent: the empty state already says so.
      if (!state.hasClips && action.type === 'noop' && action.reason !== 'nothingToUndo') return;
      event.preventDefault();
      state.run(action);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The sitting is kept for the trip to the editor. The decision in the undo window is left out on purpose.
  useReviewSession(workspaceId, started ? {
    decisions, sessionStart, currentId, batchIndex, batchIds, shown, layout,
  } : null, () => pendingApi.pendingRef.current?.id ?? null);

  const waiting = loadState === 'ready' ? clips.length : waitingCount;
  // The wrap slate's timecode is fixed when the queue empties, so it does not keep counting.
  const cleared = loadState === 'ready' && clips.length === 0 && decisions.length > 0;
  useEffect(() => {
    if (cleared && sessionStart) setSessionSeconds((Date.now() - sessionStart) / 1000);
  }, [cleared, sessionStart]);

  const pace = decisions.length >= 5 && waiting ? paceMinutes(gaps, waiting) : null;
  const subtitle = waiting === null
    ? 'Check each clip before it posts.'
    : `${waiting} ${waiting === 1 ? 'clip' : 'clips'} waiting.${pace ? ` About ${pace} min left at your pace.` : ''}`;

  const slots = batchSlots(decisions, batchIds, { currentId, pendingId: pending?.id ?? null, size: PAGE });
  const batchTally = decisions.filter((d) => d.batch === batchIndex);
  const approveArmed = armed === 'approve' || armed === 'approve-all';
  const pendingView = pending ? { decision: pending.decision, title: pending.clip.title, sendAt: pending.sendAt } : null;
  const currentDest = current ? destinations[current.id] : undefined;
  const destState: 'loading' | 'ready' | 'error' = current && destinations[current.id] ? 'ready' : current && destError.has(current.id) ? 'error' : 'loading';
  const mobileBar = stage && !isMd && canReview && !selectMode && !slate && !!current;
  const playerSize = isMd ? 'stage' : 'mobile';
  const autoplay = typeof navigator === 'undefined' || !(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;

  // The stage hides the header bar on phones (the fixed bottom bar takes its place in select mode); the list layout
  // has no select mode toggle, so its header bar shows at every width, as the old select-all row did.
  const bulkBar = (mobile: boolean) => (
    <BulkBar
      layout={mobile ? 'mobile' : 'header'}
      className={mobile || !stage ? undefined : 'hidden md:flex'}
      selectedCount={allScope ? passing.length : selected.size}
      shownPassing={shownPassing.length}
      allPassing={passing.length}
      allShownSelected={allShownSelected}
      allScope={allScope}
      armed={armed}
      busy={bulkBusy}
      onSelectAllShown={(checked) => { setArmed(null); setAllScope(false); setSelected(checked ? new Set(shownPassing.map((c) => c.id)) : new Set()); }}
      onSelectAllPassing={() => { setArmed(null); setAllScope(true); setSelected(new Set(passing.map((c) => c.id))); }}
      onClear={() => { setArmed(null); setAllScope(false); setSelected(new Set()); }}
      onArm={(kind) => setArmed(kind)}
      onCancel={() => setArmed(null)}
      onConfirm={(kind) => {
        // Nothing ticked means every waiting clip that passes its checks, as "Approve all {N}" says.
        if (kind === 'approve-all') void decideMany('APPROVE', passing.map((c) => c.id));
        else if (kind === 'approve') void decideMany('APPROVE', allScope ? passing.map((c) => c.id) : [...selected]);
        else void decideMany('REJECT', allScope ? passing.map((c) => c.id) : [...selected]);
      }}
    />
  );

  const filterLine = recording && (
    <p className="font-mono text-xs text-muted-foreground">
      {clips[0]?.sourceVideo ? `Only clips from ${clips[0].sourceVideo.title}.` : 'Only clips from one recording.'}
      <Link href={stage ? '/approvals' : '/approvals?layout=list'} className="ml-2 text-foreground underline underline-offset-2">Show all</Link>
    </p>
  );
  const lines = (filterLine || notice || refreshError) && (
    <div className="space-y-2">
      {filterLine}
      {notice && (
        <NoticeLine text={notice.text} link={{ label: notice.linkLabel, href: notice.href }}
          onDismiss={notice.dismissable ? () => setConnectHint(false) : undefined} />
      )}
      {refreshError && <RefreshErrorLine onRetry={() => void load()} />}
    </div>
  );

  const loadError = loadState === 'error' && clips.length === 0 && (
    <div role="alert" className="surface flex flex-wrap items-center gap-3 rounded-lg border border-border border-l-2 border-l-destructive p-4 text-sm">
      <span>Could not load clips waiting for review.</span>
      <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
    </div>
  );

  const emptyStates = loadState === 'ready' && clips.length === 0 && !pending && (cleared ? (
    <QueueClear decisions={decisions.map((d) => d.decision)} seconds={sessionSeconds} />
  ) : anyClips ? (
    <EmptyState
      compact
      icon={PartyPopper}
      title="All caught up"
      description="No clips are waiting for you. Approved clips post on their schedule."
      action={{ label: 'Open calendar', href: '/calendar', icon: CalendarDays }}
      secondary={{ label: 'New clip', href: '/clips/new', icon: Plus }}
    />
  ) : (
    <EmptyState
      compact
      icon={Inbox}
      title="No clips yet"
      description="Clips land here as soon as the first ones from your creators' broadcasts are made."
      action={{ label: 'See recordings', href: '/sources', icon: Radio }}
      secondary={{ label: 'New clip', href: '/clips/new', icon: Plus }}
    />
  ));

  const footer = (
    <>
      {/* Clips still being made: below the queue so the work to review comes first. */}
      <PipelineList reviewLinks hideHint />
      <div className="space-y-1">
        {speed && (speed.firstClipCount > 0 || speed.approveCount > 0) && (
          <p className="font-mono text-xs text-muted-foreground">
            Last 30 days, typical times:
            {speed.firstClipMinutes !== null && <> first clip {duration(speed.firstClipMinutes)} after a recording is found ({speed.firstClipCount})</>}
            {speed.approveMinutes !== null && <> · approved {duration(speed.approveMinutes)} after it is ready ({speed.approveCount})</>}
            {speed.postMinutes !== null && <> · first post live {duration(speed.postMinutes)} after approval ({speed.postCount})</>}
            .
          </p>
        )}
        {stage && (
          <p className="font-mono text-xs text-muted-foreground">
            Prefer the old list?{' '}
            <Link href={`/approvals?layout=list${recording ? `&recording=${encodeURIComponent(recording)}` : ''}`} className="text-foreground underline underline-offset-2">Open list view</Link>
          </p>
        )}
      </div>
    </>
  );

  // One confirm here approves and posts; the same dialog serves both layouts.
  const picker = posting && (
    <PostClipDialog clip={posting} open onClose={() => setPosting(null)} onDone={() => afterPostingRef.current(posting)} />
  );

  // The live line for screen readers: the clip now up, an undo, or why a key did nothing.
  const live = <p className="sr-only" aria-live="polite">{liveText}</p>;

  if (!stage) {
    return (
      <AppShell title="Approval queue" subtitle={subtitle} actions={<AutopilotButton />}>
        <PageStack>
          <Section id="approval-queue" title="Waiting for you" count={waiting ?? undefined}>
            {lines}
            {loadError}
            {clips.length === 0 ? (loadState === 'loading' ? (
              <SkeletonRegion label="Loading clips" className="divide-y divide-border overflow-hidden rounded-lg border border-border surface">
                {Array.from({ length: 3 }, (_, i) => (
                  <div key={i} className="flex items-center gap-4 p-4">
                    <Skeleton className="h-20 w-12 shrink-0 rounded-md" />
                    <div className="flex-1 space-y-2"><Skeleton className="h-4 w-1/2" /><Skeleton className="h-3 w-1/3" /></div>
                  </div>
                ))}
              </SkeletonRegion>
            ) : emptyStates) : (<>
              {canReview && (
                <p className="hidden text-xs text-muted-foreground md:block">
                  Keys: <Kbd>J</Kbd> <Kbd>K</Kbd> move between clips, <Kbd>A</Kbd> approves, <Kbd>R</Kbd> rejects.
                </p>
              )}
              {statusLine && <p className="font-mono text-xs text-muted-foreground" aria-hidden="true">{statusLine}</p>}
              <div className="divide-y divide-border overflow-hidden rounded-lg border border-border surface">
                {canReview && <div className="flex min-h-10 items-center px-3">{bulkBar(false)}</div>}
                {clips.slice(0, shown).map((c) => (
                  // The row a key acts on is the one in focus; focus also makes it current, so the lime follows it.
                  <div key={c.id} id={`review-${c.id}`} tabIndex={-1} onFocusCapture={() => { if (currentRef.current !== c.id) setCurrentId(c.id); }}
                    className={cn('scroll-mt-24 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring', saving.has(c.id) && 'opacity-40')}>
                    <ReviewCard clip={c} token={token} where={destinations[c.id]} noAccounts={accountCount === 0} noRuleBanner={noRule.count > 0}
                      primary={c.id === currentId && !approveArmed} canReview={canReview} canEdit={canEdit}
                      selected={allScope ? c.compliancePassed : selected.has(c.id)} onSelect={() => toggle(c.id, false)} busy={bulkBusy}
                      onDecide={(decision) => (decision === 'APPROVED' ? approve(c.id) : decide(c.id, decision))} editHref={editHref(c.id)}
                      onApproveOnly={canSchedule && needsAccountPick(c.publishPosts, destinations[c.id]?.total) ? () => decide(c.id, 'APPROVED') : undefined} />
                  </div>
                ))}
              </div>
              {clips.length > shown && (
                <div className="flex justify-center">
                  <Button size="sm" variant="outline" onClick={() => setShown((n) => n + PAGE)}>
                    Show {PAGE} more ({clips.length - shown} waiting)
                  </Button>
                </div>
              )}
            </>)}
          </Section>
          {footer}
        </PageStack>
        {live}
        {picker}
      </AppShell>
    );
  }

  const stageBody = current ? (
    <>
      {canReview && (
        <p className="hidden font-mono text-xs text-muted-foreground md:block">J K move · Space plays · A approve · R reject · Z undo · ? all keys</p>
      )}
      {/* The stage region: the player, the rail and Up next. A pointer anywhere in it keeps the current clip. */}
      <div
        id="review-stage"
        ref={stageRef}
        role="region"
        tabIndex={-1}
        aria-label={`Now reviewing ${current.title}`}
        className="grid items-start gap-6 focus-visible:outline-none xl:sticky xl:top-[72px] xl:grid-cols-[minmax(300px,360px)_minmax(0,1fr)_288px]"
      >
        {/* Not sticky below xl: there Up next sits under the stage inside the same region, so a stuck player and
            rail would stay put while the list rows scrolled over them, and a rail taller than the screen could not
            be read to its end. From xl the three columns sit side by side and the whole region sticks instead. */}
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(280px,340px)_minmax(0,1fr)] xl:contents">
          <div data-review-player className={cn('min-w-0', current.outputFormat && current.outputFormat !== 'VERTICAL_9_16' && 'self-center')}>
            <StagePlayer
              ref={playerRef}
              clip={current}
              url={mediaFor?.id === current.id ? mediaFor.url : null}
              urlState={mediaFor?.id === current.id ? mediaFor.state : 'loading'}
              nextUrl={nextUrl}
              muted={muted}
              onMutedChange={setMuted}
              autoplay={autoplay}
              size={playerSize}
              onMediaError={onMediaError}
              onPrevious={() => { const at = visible.indexOf(current); const prev = visible[at - 1]; if (prev && batchIds.includes(prev.id)) pick(prev.id, { focus: true, keepBatch: true }); }}
              onNext={() => { const a = keyAction({ key: 'j', target: null }, { ...keyState.current!.ctx, focusInQueue: true, focusInPlayer: false }); if (a) run(a); }}
            />
          </div>
          <DecisionRail
            clip={current}
            dest={currentDest}
            destState={destState}
            canReview={canReview}
            canEdit={canEdit}
            primaryLime={!approveArmed}
            busy={bulkBusy}
            fixing={fixingId === current.id}
            variant={isMd ? 'rail' : 'stacked'}
            showReasons={showReasons}
            onToggleReasons={() => setShowReasons((v) => !v)}
            editHref={editHref(current.id)}
            onApprove={() => approve(current.id)}
            onApproveOnly={canSchedule && needsAccountPick(current.publishPosts, currentDest?.total) ? () => decide(current.id, 'APPROVED') : undefined}
            onReject={() => decide(current.id, 'REJECTED')}
            onFix={() => void fix(current.id)}
            onBeforeNavigate={beforeNavigate}
            onRate={(rating) => setClips((prev) => prev.map((c) => (c.id === current.id ? { ...c, rating } : c)))}
            flashProblems={flashProblems}
            pending={pendingView}
            statusLine={statusLine}
            onUndo={() => { if (!pendingApi.undo()) showStatus('Nothing to undo.'); }}
            noAccounts={accountCount === 0}
          />
        </div>
        {/* Below xl the outer grid is one column, so Up next simply sits under the stage at full width. */}
        <div className="min-w-0">
          <UpNextList
            clips={clips.slice(0, shown)}
            currentId={currentId}
            onPick={(id) => pick(id, { focus: true })}
            selectMode={selectMode && canReview}
            selected={allScope ? new Set(passing.map((c) => c.id)) : selected}
            selectable={selectable}
            saving={saving}
            onToggle={toggle}
            moreCount={Math.max(0, clips.length - shown)}
            onMore={() => setShown((n) => n + PAGE)}
            header={selectMode && canReview && isMd ? bulkBar(false) : <UpNextHeading count={Math.min(shown, clips.length)} />}
            fixedHeight={isXl}
          />
        </div>
      </div>
    </>
  ) : null;

  // Shown where the stage was while a decision can still be undone but the stage itself is gone (batch slate or the
  // last clip decided), so Z and the Undo button keep working.
  const looseUndo = pendingView && (slate || !current) && (
    <UndoStrip pending={pendingView} statusLine={null} onUndo={() => { if (!pendingApi.undo()) showStatus('Nothing to undo.'); }} />
  );

  const sectionAction = clips.length > 0 || slate ? (
    <>
      <BatchRuler slots={slots} batch={batchIndex + 1} waiting={clips.length} className="w-full md:w-auto" />
      <Button size="sm" variant="ghost" className="hidden md:inline-flex" aria-label="Keyboard keys" onClick={() => setHelpOpen(true)}>?</Button>
      {canReview && (
        <Button size="sm" variant={selectMode ? 'selected' : 'ghost'} aria-pressed={selectMode}
          // Leaving select mode also clears the ticks: the boxes are hidden then, and a selection nobody can see
          // should not be waiting behind the next group action.
          onClick={() => { if (selectMode) { setSelectMode(false); setArmed(null); setSelected(new Set()); setAllScope(false); } else setSelectMode(true); }}>
          {selectMode ? 'Done' : 'Select'}
        </Button>
      )}
    </>
  ) : undefined;

  return (
    <AppShell title="Approval queue" subtitle={subtitle} actions={<AutopilotButton />}>
      <PageStack className={cn(mobileBar || (selectMode && !isMd) ? 'pb-24' : undefined)}>
        {lines}
        <Section id="approval-queue" title="Now reviewing" count={current && batchPos > 0 ? `${batchPos} of ${batchSize}` : undefined} action={sectionAction}>
          {loadError}
          {looseUndo}
          {clips.length === 0 && loadState === 'loading' ? (
            <SkeletonRegion label="Loading clips" className="grid items-start gap-6 lg:grid-cols-[minmax(280px,340px)_minmax(0,1fr)] xl:grid-cols-[minmax(300px,360px)_minmax(0,1fr)_288px]">
              <Skeleton className="mx-auto aspect-[9/16] h-[56vh] max-h-[480px] rounded-lg md:h-[min(max(420px,calc(100vh-400px)),640px)] md:max-h-none" />
              <div className="space-y-3 rounded-lg border border-border p-5">
                {[40, 90, 70, 100, 60, 50].map((w) => <Skeleton key={w} className="h-4" style={{ width: `${w}%` }} />)}
              </div>
              <div className="hidden space-y-1 xl:block">
                {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-14 w-full" />)}
              </div>
            </SkeletonRegion>
          ) : slate && clips.length > 0 ? (
            <BatchSlate
              seconds={slateSeconds}
              approved={batchTally.filter((d) => d.decision === 'APPROVED').length}
              rejected={batchTally.filter((d) => d.decision === 'REJECTED').length}
              onNext={startNextBatch}
              // Leaves the queue; the rest is kept for the next visit, and a decision still in its undo window goes out.
              onStop={() => { beforeNavigate(); router.push(homeFor(workspaceRole)); }}
            />
          ) : clips.length === 0 ? emptyStates : stageBody}
        </Section>
        {footer}
      </PageStack>
      {live}
      {picker}
      {mobileBar && current && (
        <MobileDecisionBar
          clip={current}
          canEdit={canEdit}
          primaryLime={!approveArmed}
          busy={bulkBusy}
          fixing={fixingId === current.id}
          editHref={editHref(current.id)}
          onApprove={() => approve(current.id)}
          onReject={() => decide(current.id, 'REJECTED')}
          onFix={() => void fix(current.id)}
          onBeforeNavigate={beforeNavigate}
        />
      )}
      {/* Not over the batch slate: its "Next 20 clips" is the one lime button there. */}
      {canReview && selectMode && !isMd && clips.length > 0 && !slate && bulkBar(true)}
      <KeyHelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} canReview={canReview} />
    </AppShell>
  );
}
