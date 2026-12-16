'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { CalendarDays, CheckCircle2, Inbox, Link2, PartyPopper, PlayCircle, Plus, Radio, X, XCircle } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { AutopilotButton } from '@/components/AutopilotButton';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { approvalToast } from '@/lib/approval-toast';
import { apiRequest, type ClipListItem, type ClipSummary, type SocialAccount } from '@/lib/saas-types';
import { PipelineList } from '@/components/PipelineStatus';
import { ReviewCard, type ClipDestinations } from '@/components/clips/ReviewCard';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';
import { PageStack, Section } from '@/components/ui/section';
import { QueueClear, SessionReel, type Decision } from '@/components/momentum/SessionReel';
import { useMilestones } from '@/components/momentum/useMilestones';

interface Speed {
  firstClipMinutes: number | null; firstClipCount: number;
  approveMinutes: number | null; approveCount: number;
  postMinutes: number | null; postCount: number;
}

/** The bulk endpoint takes at most this many clips per request. */
const BULK_CHUNK = 100;
/** The destinations check takes this many clips per request; the requests go out together. */
const DESTINATIONS_CHUNK = 50;
/** Cards rendered at first and added each time the reviewer reaches the end, so a long queue keeps a small page. */
const PAGE = 20;
/**
 * After a single approve or reject, the list is read again this long after the last one, not after each: a
 * reviewer working with A and R makes several decisions in that time, and each card already left the list.
 */
const RELOAD_AFTER_DECISIONS_MS = 2_000;

/** Minutes as the largest unit that reads well: 40 min, 3.5 h, 2 days. */
function duration(minutes: number) {
  if (minutes < 1) return 'under a minute';
  if (minutes < 90) return `${Math.round(minutes)} min`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 6) / 10} h`;
  return `${Math.round(minutes / 144) / 10} days`;
}

// useSearchParams needs a Suspense boundary for the static build.
export default function ApprovalsQueuePage() {
  return <Suspense fallback={null}><ApprovalsQueue /></Suspense>;
}

function ApprovalsQueue() {
  const { token, notify, permissions } = useAuth();
  const canReview = permissions.includes('clip.review');
  const canEdit = permissions.includes('clip.edit');
  // `?recording=<id>` (from "Review" on a recording still being clipped) shows only that recording's clips.
  const recording = useSearchParams().get('recording');
  const [destinations, setDestinations] = useState<Record<string, ClipDestinations>>({});
  const [speed, setSpeed] = useState<Speed | null>(null);
  const [clips, setClips] = useState<ClipListItem[]>([]);
  // How many cards are on the page; Select all, the counts and Approve all still use every waiting clip.
  const [shown, setShown] = useState(PAGE);
  // A card J or K moved to that was not on the page yet: focused once it has rendered.
  const [focusNext, setFocusNext] = useState<string | null>(null);
  // Whether the workspace has made any clip yet: "All caught up" only means something once it has.
  const [anyClips, setAnyClips] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmBulkReject, setConfirmBulkReject] = useState(false);
  const [confirmApproveAll, setConfirmApproveAll] = useState(false);
  // "Approve all" turns into its confirm in the same spot: a double click would approve every clip. Clicks in the
  // first moment after the switch are ignored.
  const confirmArmedAt = useRef(0);
  // Connected posting accounts; when there are none, approving says where to connect one.
  const [accountCount, setAccountCount] = useState<number | null>(null);
  const [connectHint, setConnectHint] = useState(false);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  // Clips whose decision is on its way to the server: each card leaves the list at once instead of after the
  // round trip, the other cards stay usable meanwhile, and load() does not bring one back too early.
  const inFlight = useRef<Set<string>>(new Set());
  // The workspace's approved and posted counts, for milestone toasts (first clip approved, 25 approved…).
  const [milestones, setMilestones] = useState<{ approved: number; posted: number } | null>(null);
  // Only the newest load may change the list: an older answer arriving late would bring back decided clips.
  const loadSeq = useRef(0);
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // This sitting: each decision in order, and when the first was made, for the session reel and the wrap slate.
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [sessionStart, setSessionStart] = useState<number | null>(null);
  const [sessionSeconds, setSessionSeconds] = useState(0);
  useMilestones(milestones);
  const record = (decision: Decision, count = 1) => {
    if (count <= 0) return;
    setSessionStart((start) => start ?? Date.now());
    setDecisions((prev) => [...prev, ...Array<Decision>(count).fill(decision)]);
  };

  const load = useCallback(async () => {
    if (!token) return;
    // A load now replaces any reload still waiting after a decision.
    if (reloadTimer.current) { clearTimeout(reloadTimer.current); reloadTimer.current = null; }
    const seq = ++loadSeq.current;
    // Only the clips waiting for a person (finished, awaiting approval or flagged, not archived), in review order,
    // in the light list shape; the counts for milestones and "No clips yet" come from the summary.
    const queuePath = `/api/v1/clips?view=list&queue=review${recording ? `&sourceVideoId=${encodeURIComponent(recording)}` : ''}`;
    const [res, summaryRes] = await Promise.all([
      apiRequest<ClipListItem[]>(queuePath, { token }),
      apiRequest<ClipSummary>('/api/v1/clips/summary', { token }),
    ]);
    if (seq !== loadSeq.current) return;
    if (summaryRes.ok && summaryRes.json.data) {
      setAnyClips(summaryRes.json.data.total > 0);
      setMilestones({ approved: summaryRes.json.data.approved, posted: summaryRes.json.data.posted });
    }
    if (res.ok && res.json.data) {
      const waiting = res.json.data.filter((c) => !inFlight.current.has(c.id));
      setClips(waiting);
      // Keep only selections that are still waiting.
      setSelected((prev) => new Set([...prev].filter((id) => waiting.some((c) => c.id === id))));
      // Where each clip can post, checked the way the publishing step will, 50 clips a request, all at once.
      const batches: string[] = [];
      for (let i = 0; i < waiting.length; i += DESTINATIONS_CHUNK) {
        batches.push(waiting.slice(i, i + DESTINATIONS_CHUNK).map((c) => c.id).join(','));
      }
      const answers = await Promise.all(batches.map((ids) => apiRequest<ClipDestinations[]>(`/api/v1/clips/destinations?ids=${ids}`, { token })));
      if (seq !== loadSeq.current) return;
      const found: Record<string, ClipDestinations> = {};
      for (const where of answers) for (const row of where.ok && where.json.data ? where.json.data : []) found[row.clipId] = row;
      setDestinations(found);
    }
    setLoadState(res.ok && res.json.data ? 'ready' : 'error');
  }, [token, recording]);

  useEffect(() => {
    void load();
  }, [load]);

  // A different recording filter starts again from the first cards.
  useEffect(() => { setShown(PAGE); }, [recording]);

  // No reload may fire after the page is left.
  useEffect(() => () => { if (reloadTimer.current) clearTimeout(reloadTimer.current); }, []);

  /** Reads the list again once decisions stop for a moment; each decided card already left the list. */
  const reloadSoon = () => {
    // A load already on its way may have read the queue before this decision was saved, so its answer could put
    // the decided card back: it is dropped, and the reload below reads the queue afresh.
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

  /** After an approval, point to Social accounts when nothing is connected yet. Approving is never blocked. */
  const afterApprove = () => {
    if (accountCount === 0) setConnectHint(true);
  };

  async function decide(id: string, decision: 'APPROVED' | 'REJECTED') {
    if (!token || inFlight.current.has(id)) return;
    // The next card takes this one's place straight away (well inside the 400 ms a person notices), so a
    // reviewer keeps their rhythm; a refusal puts the card back below.
    const index = clips.findIndex((c) => c.id === id);
    const nextId = clips[index + 1]?.id ?? clips[index - 1]?.id;
    inFlight.current.add(id);
    setClips((prev) => prev.filter((c) => c.id !== id));
    setSelected((prev) => { const next = new Set(prev); next.delete(id); return next; });
    if (nextId) requestAnimationFrame(() => document.getElementById(`review-${nextId}`)?.focus({ preventScroll: false }));
    const res = await apiRequest<{ publishedPosts?: unknown[]; tiktokInboxPosts?: unknown[]; heldPosts?: unknown[] }>(`/api/v1/clips/${id}/decision`, {
      method: 'POST',
      token,
      body: { decision },
    });
    if (res.ok) {
      record(decision);
      if (decision === 'APPROVED') afterApprove();
      notify(decision === 'REJECTED' ? 'Clip rejected.'
        : approvalToast(res.json.data?.publishedPosts?.length ?? 0, res.json.data?.tiktokInboxPosts?.length ?? 0, res.json.data?.heldPosts?.length ?? 0), 'success');
    } else {
      // e.g. someone else already decided on this clip; reload so the list matches reality.
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not save your decision. Try again.', 'error');
    }
    inFlight.current.delete(id);
    // A refused decision reloads at once so the card comes back; a saved one waits for the reviewer to pause.
    if (res.ok) reloadSoon();
    else await load();
  }

  /** Approve or reject clips in requests of up to 100, the most the endpoint takes at once. */
  async function decideMany(action: 'APPROVE' | 'REJECT', ids: string[]) {
    if (!token || bulkBusy || ids.length === 0) return;
    setBulkBusy(true);
    let succeeded = 0;
    let failed = 0;
    let firstError: string | null = null;
    for (let i = 0; i < ids.length; i += BULK_CHUNK) {
      const chunk = ids.slice(i, i + BULK_CHUNK);
      const res = await apiRequest<{ succeeded: number; failed: number; results: { clipId: string; ok: boolean; error?: string }[] }>(
        '/api/v1/clips/bulk', { method: 'POST', token, body: { action, clipIds: chunk } },
      );
      if (!res.ok || !res.json.data) {
        // Stop at the first refused request (for example the rate limit); the rest stay waiting.
        failed += ids.length - i;
        firstError ??= typeof res.json.error === 'string' ? res.json.error : 'Could not save your decisions. Try again.';
        break;
      }
      succeeded += res.json.data.succeeded;
      failed += res.json.data.failed;
      firstError ??= res.json.data.results.find((r) => !r.ok)?.error ?? null;
    }
    setBulkBusy(false);
    setConfirmBulkReject(false);
    setConfirmApproveAll(false);
    const verb = action === 'APPROVE' ? 'Approved' : 'Rejected';
    record(action === 'APPROVE' ? 'APPROVED' : 'REJECTED', succeeded);
    if (action === 'APPROVE' && succeeded > 0) afterApprove();
    if (failed === 0) {
      notify(`${verb} ${succeeded} ${succeeded === 1 ? 'clip' : 'clips'}.`, 'success');
    } else if (succeeded === 0) {
      notify(firstError ?? 'Could not save your decisions. Try again.', 'error');
    } else {
      notify(`${verb} ${succeeded}. ${failed} not changed: ${firstError ?? 'Some clips could not be decided.'}`, 'error');
    }
    setSelected(new Set());
    await load();
  }

  const selectable = clips.filter((c) => c.compliancePassed);
  // Clips whose creator has no posting rule (with accounts connected): counted once for a single banner.
  const noRule = useMemo(() => {
    const waiting = clips.filter((c) => destinations[c.id]?.total === 0);
    return { count: waiting.length, creators: [...new Set(waiting.map((c) => c.creator?.displayName).filter((n): n is string => !!n))] };
  }, [clips, destinations]);
  const allSelected = selectable.length > 0 && selectable.every((c) => selected.has(c.id));
  const toggle = (id: string) => { setConfirmApproveAll(false); setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  }); };

  /** Bring the first waiting clip into view and move focus to it, so the reviewer can start straight away. */
  const reviewNext = () => {
    const first = clips[0];
    if (!first) return;
    const el = document.getElementById(`review-${first.id}`);
    if (!el) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    el.focus({ preventScroll: true });
  };
  // Keys a reviewer knows from mail and review tools: J and K move between clips, A approves and R rejects the
  // clip in focus (the first one when none is). Ignored while typing or when a modifier is held.
  useEffect(() => {
    if (!canReview) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], video, details[open] summary')) return;
      const key = event.key.toLowerCase();
      if (!['j', 'k', 'a', 'r'].includes(key) || clips.length === 0) return;
      const focusedId = document.activeElement?.closest<HTMLElement>('[id^="review-"]')?.id.slice('review-'.length);
      const at = Math.max(0, clips.findIndex((c) => c.id === focusedId));
      const current = clips[at]!;
      event.preventDefault();
      if (key === 'j' || key === 'k') {
        const toIndex = Math.min(clips.length - 1, Math.max(0, at + (key === 'j' ? (focusedId ? 1 : 0) : -1)));
        const to = clips[toIndex]!;
        // Past the last card on the page: add the next cards, then focus once they have rendered.
        if (toIndex >= shown) {
          setShown((n) => Math.max(n, toIndex + PAGE));
          setFocusNext(to.id);
          return;
        }
        focusCard(to.id);
      } else if (key === 'a') {
        if (current.compliancePassed && !bulkBusy) void decide(current.id, 'APPROVED');
      } else if (!bulkBusy) {
        void decide(current.id, 'REJECTED');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Focuses a card J or K reached beyond the old end of the page, once it is on the page.
  useEffect(() => {
    if (!focusNext) return;
    if (document.getElementById(`review-${focusNext}`)) focusCard(focusNext);
    setFocusNext(null);
  }, [focusNext, shown]);

  // Adds the next cards when the end of the list scrolls into view (the "Show more" button does the same). The
  // observer is made again after each step, because a new one reports at once: if the end is still in view after
  // twenty short cards, the next twenty follow without waiting for a scroll.
  const [moreSentinel, setMoreSentinel] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!moreSentinel || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) setShown((n) => n + PAGE);
    }, { rootMargin: '600px 0px' });
    observer.observe(moreSentinel);
    return () => observer.disconnect();
  }, [moreSentinel, shown]);

  const waiting = loadState === 'ready' ? clips.length : null;
  // The wrap slate's timecode is fixed when the queue empties, so it does not keep counting.
  const cleared = loadState === 'ready' && clips.length === 0 && decisions.length > 0;
  useEffect(() => {
    if (cleared && sessionStart) setSessionSeconds((Date.now() - sessionStart) / 1000);
  }, [cleared, sessionStart]);

  return (
    <AppShell
      title="Approval queue"
      subtitle={waiting ? `${waiting} ${waiting === 1 ? 'clip is' : 'clips are'} waiting for you.` : 'Check each clip before it posts.'}
      actions={
        <>
          <AutopilotButton />
          {canReview && clips.length > 0 && (
            <Button size="sm" onClick={reviewNext}>
              <PlayCircle className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> Review next
            </Button>
          )}
        </>
      }
    >
      <PageStack>
        <Section
          id="approval-queue"
          title="Waiting for you"
          count={waiting ?? undefined}
        >
          {recording && (
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <span>Showing clips from one recording{clips[0]?.sourceVideo ? `: ${clips[0].sourceVideo.title}` : ''}.</span>
              <Link href="/approvals" className="text-primary hover:underline">Show all</Link>
            </p>
          )}
          {accountCount === 0 && !connectHint && clips.length > 0 && (
            // Said once for the whole queue, not on every clip: nothing posts until an account is connected.
            <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-warning/50 bg-card px-3 py-2 text-sm">
              <span className="flex-1">No social account is connected, so approved clips wait here until you connect one.</span>
              <Button size="sm" variant="secondary" asChild>
                <Link href="/social-accounts"><Link2 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> Connect an account</Link>
              </Button>
            </div>
          )}
          {accountCount !== null && accountCount > 0 && noRule.count > 0 && (
            // Said once for the queue instead of on every row: these clips have no account to go to yet.
            <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-warning/50 bg-card px-3 py-2 text-sm">
              <span className="flex-1">
                {noRule.count === 1 ? '1 clip has' : `${noRule.count} clips have`} no posting rule
                {noRule.creators.length > 0 ? ` (${noRule.creators.slice(0, 3).join(', ')}${noRule.creators.length > 3 ? ` and ${noRule.creators.length - 3} more` : ''})` : ''}, so approving keeps them here until you choose where they post.
              </span>
              <Button size="sm" variant="secondary" asChild>
                <Link href="/social-accounts"><Link2 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> Set posting rules</Link>
              </Button>
            </div>
          )}
          {connectHint && (
            <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm">
              <span className="flex-1">Approved. Connect where clips post to publish it.</span>
              <Button size="sm" variant="secondary" asChild>
                <Link href="/social-accounts"><Link2 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> Connect an account</Link>
              </Button>
              <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Dismiss" onClick={() => setConnectHint(false)}>
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          )}
          {loadState === 'error' && (
            <div role="alert" className="flex items-center gap-3 text-sm">
              <span>Could not load clips waiting for approval.</span>
              <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
            </div>
          )}
          {clips.length === 0 ? loadState === 'loading' ? (
            <SkeletonRegion label="Loading clips waiting for approval" className="divide-y divide-border overflow-hidden rounded-xl border border-border surface">
              {Array.from({ length: 3 }, (_, i) => (
                <div key={i} className="flex items-center gap-4 p-4">
                  <Skeleton className="h-20 w-12 shrink-0 rounded-md" />
                  <div className="flex-1 space-y-2"><Skeleton className="h-4 w-1/2" /><Skeleton className="h-3 w-1/3" /></div>
                  <Skeleton className="hidden h-8 w-24 sm:block" />
                </div>
              ))}
            </SkeletonRegion>
          ) : loadState === 'ready' && (cleared ? (
            <QueueClear decisions={decisions} seconds={sessionSeconds} />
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
              action={{ label: 'See broadcasts', href: '/livestreams', icon: Radio }}
              secondary={{ label: 'New clip', href: '/clips/new', icon: Plus }}
            />
          )) : (<>
            <SessionReel decisions={decisions} remaining={clips.length} />
            {canReview && (
              <p className="hidden text-xs text-muted-foreground md:block">
                Keys: <Kbd>J</Kbd> <Kbd>K</Kbd> move between clips, <Kbd>A</Kbd> approves, <Kbd>R</Kbd> rejects.
              </p>
            )}
            <div className="divide-y divide-border overflow-hidden rounded-xl border border-border surface">
              {canReview && (
                <div className="flex flex-wrap items-center gap-3 p-3 text-xs">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={allSelected} disabled={bulkBusy || selectable.length === 0}
                      onChange={() => { setConfirmApproveAll(false); setSelected(allSelected ? new Set() : new Set(selectable.map((c) => c.id))); }} />
                    Select all that pass their checks ({selectable.length})
                  </label>
                  {/* Clips that fail their checks cannot be approved, so "all" means every clip shown that passes. */}
                  {selected.size === 0 && selectable.length >= 2 && (
                    <div className="ml-auto flex items-center gap-2">
                      {confirmApproveAll && (
                        <Button size="sm" variant="ghost" disabled={bulkBusy} onClick={() => setConfirmApproveAll(false)}>Cancel</Button>
                      )}
                      <Button size="sm" variant={confirmApproveAll ? 'default' : 'outline'} disabled={bulkBusy}
                        onClick={() => {
                          if (!confirmApproveAll) { confirmArmedAt.current = Date.now(); setConfirmApproveAll(true); return; }
                          if (Date.now() - confirmArmedAt.current < 600) return;
                          void decideMany('APPROVE', selectable.map((c) => c.id));
                        }}>
                        <CheckCircle2 className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                        {confirmApproveAll ? `Approve ${selectable.length} clips? Confirm` : `Approve all ${selectable.length}`}
                      </Button>
                    </div>
                  )}
                  {selected.size > 0 && (
                    <div className="ml-auto flex items-center gap-2">
                      <span className="text-muted-foreground">{selected.size} selected</span>
                      <Button size="sm" disabled={bulkBusy} onClick={() => void decideMany('APPROVE', [...selected])}>
                        <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Approve selected
                      </Button>
                      {!confirmBulkReject ? (
                        <Button size="sm" variant="outline" disabled={bulkBusy} onClick={() => setConfirmBulkReject(true)}>
                          <XCircle className="mr-1 h-3.5 w-3.5" /> Reject selected
                        </Button>
                      ) : (
                        <Button size="sm" variant="destructive" disabled={bulkBusy} onClick={() => void decideMany('REJECT', [...selected])}>
                          Confirm reject {selected.size}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              )}
              {clips.slice(0, shown).map((c, index) => (
                // Focus target for "Review next".
                <div key={c.id} id={`review-${c.id}`} tabIndex={-1} className="scroll-mt-24 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                  <ReviewCard clip={c} token={token} where={destinations[c.id]} noAccounts={accountCount === 0} noRuleBanner={noRule.count > 0} primary={index === 0} canReview={canReview} canEdit={canEdit}
                    selected={selected.has(c.id)} onSelect={() => toggle(c.id)} busy={bulkBusy}
                    onDecide={(decision) => void decide(c.id, decision)} />
                </div>
              ))}
            </div>
            {clips.length > shown && (
              <div ref={setMoreSentinel} className="flex justify-center">
                <Button size="sm" variant="outline" onClick={() => setShown((n) => n + PAGE)}>
                  Show more ({clips.length - shown} more waiting)
                </Button>
              </div>
            )}
          </>)}
        </Section>
        {/* Clips still being made: below the queue so the work to review comes first. */}
        <PipelineList reviewLinks hideHint />
        {speed && (speed.firstClipCount > 0 || speed.approveCount > 0) && (
          <p className="text-xs text-muted-foreground">
            Last 30 days, typical times:
            {speed.firstClipMinutes !== null && <> first clip {duration(speed.firstClipMinutes)} after a recording is found ({speed.firstClipCount})</>}
            {speed.approveMinutes !== null && <> · approved {duration(speed.approveMinutes)} after it is ready ({speed.approveCount})</>}
            {speed.postMinutes !== null && <> · first post live {duration(speed.postMinutes)} after approval ({speed.postCount})</>}
            .
          </p>
        )}
      </PageStack>
    </AppShell>
  );
}

/** Moves keyboard focus to a review card and brings it into view. */
function focusCard(id: string) {
  const el = document.getElementById(`review-${id}`);
  el?.focus({ preventScroll: true });
  el?.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[0.7rem] text-foreground">{children}</kbd>;
}
