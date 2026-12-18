'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { DemoProjects } from '@/components/DemoProjects';
import { HeroPasteBar } from '@/components/HeroPasteBar';
import { GoingOutList } from '@/components/home/GoingOutList';
import { LatestClipsWall } from '@/components/home/LatestClipsWall';
import { YourTurn } from '@/components/home/YourTurn';
import { HomeNumbers } from '@/components/home/HomeNumbers';
import { InviteNudge } from '@/components/home/InviteNudge';
import { OnAirWeek } from '@/components/momentum/OnAirWeek';
import { useMilestones } from '@/components/momentum/useMilestones';
import { PipelineList, usePipelineStatus } from '@/components/PipelineStatus';
import { SetupChecklist } from '@/components/SetupChecklist';
import { TopClipCard } from '@/components/TopClipCard';
import { Button } from '@/components/ui/button';
import { PageStack } from '@/components/ui/section';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';
import { goingOut, turnRows, untouched, type GoingOut, type OpenPost, type PickableRecording } from '@/lib/home-turn';
import { momentumClipsFromSummary } from '@/lib/momentum';
import { apiRequest, type ClipListItem, type ClipSummary, type SocialAccount } from '@/lib/saas-types';
import { usePolling } from '@/lib/use-polling';
import { cn } from '@/lib/utils';

type StateCounts = { pick: number; working: number; done: number };
type CreatorState = { id: string; displayName: string; sourceAccessError?: string | null };

/** Recordings with moments to pick, newest first, with how many recordings there are in all. */
const PICK_PATH = '/api/v1/monitor/videos?state=pick&limit=30';
/**
 * The clips the Latest clips row shows: newest finished and not archived, in the review order it always used. The
 * counts come from /api/v1/clips/summary, so Home never loads every clip.
 */
const LATEST_PATH = '/api/v1/clips?view=list&executionStatus=COMPLETED&archived=exclude&limit=4';
/** Posts still on their way, and the ones that did not go out. */
const POSTS_PATH = '/api/v1/publish-queue?open=1';
const AWAITING_REVIEW = ['AWAITING_APPROVAL', 'NEEDS_REVIEW'];
/** A fingerprint of what Home shows; the lists are read again only when it changes. */
const CHANGES_PATH = '/api/v1/home/changes';
/** Read everything again at least this often, for what the fingerprint does not cover (an error on a recording). */
const FULL_READ_EVERY_MS = 120_000;

/**
 * Home answers three things, in this order: what waits on me (with the one button that does it), start something new
 * (paste a link), and what goes on by itself (with a way to stop it). Everything else lives on its own page.
 */
export default function DashboardPage() {
  const { token, notify, permissions } = useAuth();
  const [recordings, setRecordings] = useState<PickableRecording[]>([]);
  const [counts, setCounts] = useState<StateCounts | null>(null);
  // The workspace's clip counts and recent approval and post times (null until the first answer).
  const [summary, setSummary] = useState<ClipSummary | null>(null);
  const [latest, setLatest] = useState<ClipListItem[]>([]);
  const [posts, setPosts] = useState<OpenPost[]>([]);
  const [creators, setCreators] = useState<CreatorState[]>([]);
  const [accounts, setAccounts] = useState<SocialAccount[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [cancelling, setCancelling] = useState<ReadonlySet<string>>(new Set());
  // Only the newest answer counts: an older refresh must not bring back posts that were just cancelled.
  const asked = useRef(0);
  useMilestones(summary ? { approved: summary.approved, posted: summary.posted } : null);
  // Clip-shaped stand-ins for the week tally and the run of days.
  const momentum = useMemo(() => (summary ? momentumClipsFromSummary(summary) : []), [summary]);

  const canReview = permissions.includes('clip.review');
  const canSchedule = permissions.includes('post.schedule');
  // Picking moments and looking after channels and accounts is for members and up, the only roles with both rights.
  const canMake = canReview && permissions.includes('clip.edit');

  const load = useCallback(async () => {
    if (!token) return;
    const turn = ++asked.current;
    const [videosRes, summaryRes, latestRes, postsRes, creatorsRes, accountsRes] = await Promise.all([
      apiRequest<PickableRecording[]>(PICK_PATH, { token }),
      apiRequest<ClipSummary>('/api/v1/clips/summary', { token }),
      apiRequest<ClipListItem[]>(LATEST_PATH, { token }),
      apiRequest<OpenPost[]>(POSTS_PATH, { token }),
      // Shared with the rest of the page through the 10 s cache.
      apiRequest<CreatorState[]>('/api/v1/creators', { token, cache: true }),
      apiRequest<SocialAccount[]>('/api/v1/social-accounts', { token, cache: true }),
    ]);
    if (turn !== asked.current) return;
    lastFullRead.current = Date.now();
    if (videosRes.ok && videosRes.json.data) {
      setRecordings(videosRes.json.data);
      setCounts((videosRes.json as { meta?: { stateCounts?: StateCounts } }).meta?.stateCounts ?? null);
    }
    if (summaryRes.ok && summaryRes.json.data) setSummary(summaryRes.json.data);
    if (latestRes.ok && latestRes.json.data) setLatest(latestRes.json.data);
    if (postsRes.ok && postsRes.json.data) setPosts(postsRes.json.data);
    if (creatorsRes.ok && creatorsRes.json.data) setCreators(creatorsRes.json.data);
    if (accountsRes.ok && accountsRes.json.data) setAccounts(accountsRes.json.data);
    setLoadFailed([videosRes, summaryRes, latestRes, postsRes, creatorsRes, accountsRes].some((res) => !res.ok));
    setLoaded(true);
  }, [token]);

  // The timer asks for the fingerprint first and reads the six lists only when it moved, when posts are on their way
  // (their state changes with the clock), or when the last full read is a while ago.
  const stamp = useRef<string | null>(null);
  const lastFullRead = useRef(0);
  const postsOut = useRef(false);
  const refresh = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<{ stamp: string }>(CHANGES_PATH, { token });
    const next = res.ok ? res.json.data?.stamp ?? null : null;
    const due = Date.now() - lastFullRead.current >= FULL_READ_EVERY_MS;
    if (next !== null && next === stamp.current && !due && !postsOut.current) return;
    stamp.current = next;
    await load();
  }, [token, load]);
  useEffect(() => { void refresh(); }, [refresh]);

  // The progress list below keeps its own watch: when a recording joins it, moves on or leaves it, the rest of the
  // page is read again, so what was just found or made is at the top at once.
  const pipeline = usePipelineStatus();
  const moving = pipeline?.items.map((item) => `${item.videoId}:${item.stage}:${item.clipsFinished}`).join(' ');
  const seen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (moving === undefined) return;
    if (seen.current !== undefined && seen.current !== moving) void load();
    seen.current = moving;
  }, [moving, load]);

  const queue = useMemo(() => goingOut(posts), [posts]);
  // Refreshed while something moves: work on a recording or a clip, or a post on its way.
  const working = (counts?.working ?? 0) > 0 || (summary?.inProgress ?? 0) > 0;
  postsOut.current = queue.length > 0;
  usePolling(refresh, working ? 10_000 : 30_000, working || queue.length > 0);

  async function cancelPosts(row: GoingOut) {
    const open = row.posts.filter((post) => post.status === 'SCHEDULED');
    if (!token || !open.length || cancelling.has(row.clip.id)) return;
    setCancelling((now) => new Set(now).add(row.clip.id));
    const results = await Promise.all(open.map((post) =>
      apiRequest(`/api/v1/publish-queue/${post.id}/cancel`, { method: 'POST', token, body: {} }).catch(() => null)));
    const failed = results.filter((res) => !res?.ok);
    const reason = failed[0]?.json.error;
    if (failed.length) {
      notify(`${failed.length < open.length ? `${open.length - failed.length} of ${open.length} posts cancelled. ` : ''}${typeof reason === 'string' ? reason : 'Could not cancel. Try again.'}`, 'error');
    } else {
      notify(`${open.length === 1 ? 'Post' : `${open.length} posts`} cancelled. The clip is kept, so you can post it later.`, 'success',
        { label: 'Open clip', href: `/clips/${row.clip.id}` });
    }
    await load().catch(() => undefined);
    setCancelling((now) => { const next = new Set(now); next.delete(row.clip.id); return next; });
  }

  // Finished clips waiting for a decision, not archived: the same clips the Approval queue lists.
  const waiting = summary?.awaitingReview ?? 0;
  const waitingClip = latest.find((clip) => AWAITING_REVIEW.includes(clip.approvalStatus)) ?? null;
  const completed = summary?.completed ?? 0;
  const approved = summary?.approved ?? 0;
  const rows = turnRows({
    waiting, waitingTitle: waitingClip?.title, waitingThumbnail: waitingClip?.thumbnailUrl ?? waitingClip?.sourceVideo?.thumbnailUrl,
    recordings,
    failedPosts: posts.filter((post) => post.status === 'FAILED').length,
    signedOut: accounts.filter((account) => (account.status ?? 'CONNECTED') !== 'CONNECTED').length,
    failingChannels: creators.filter((creator) => creator.sourceAccessError),
    canReview, canMake, canSchedule, canManage: canMake,
  });
  // Samples only before anything was brought in: after that, its own progress is the thing to watch.
  const untouchedWorkspace = loaded && counts !== null && counts.pick + counts.working + counts.done === 0 && summary !== null && completed === 0;
  // Numbers come after the first approved clip; until then Home shows only the path to it.
  const withNumbers = loaded && approved > 0;
  // How many samples the demo row found; the paste box only offers "Try a sample project" when there are some.
  const [demoCount, setDemoCount] = useState(0);

  // "Try a sample project": bring the demo row into view and put keyboard focus on its first card.
  const showSamples = useCallback(() => {
    const row = document.getElementById('demo-projects');
    if (!row) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    row.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
    row.querySelector<HTMLElement>('a[href]')?.focus({ preventScroll: true });
  }, []);

  return (
    <AppShell title="Home">
      <PageStack className="space-y-8">
        {loadFailed && (
          <div role="alert" className="flex items-center justify-between gap-3 rounded-md border border-border bg-card p-3 text-sm">
            <span>Part of this page could not load.</span>
            <Button variant="outline" pending={retrying} onClick={() => { setRetrying(true); void load().finally(() => setRetrying(false)); }}>Try again</Button>
          </div>
        )}
        {!loaded ? (
          <SkeletonRegion label="Loading what needs you"><Skeleton className="h-[88px] w-full rounded-lg" /></SkeletonRegion>
        ) : <YourTurn rows={rows} />}
        {canMake && (
          <HeroPasteBar quiet={!loaded || rows.length > 0} onAdded={() => void load()}
            onTrySample={untouchedWorkspace && demoCount > 0 ? showSamples : undefined} />
        )}
        {untouchedWorkspace && <DemoProjects onLoaded={setDemoCount} />}
        {/* Below the paste box: the card appears only once its own request answers, and arriving above the
            main action would push the paste box down after the page looked ready. It also waits until nothing
            needs the person (Your turn is empty): one fewer block while there is work to do, and the ask lands
            at a good moment, when they are caught up. */}
        {loaded && rows.length === 0 && <InviteNudge posted={summary?.posted ?? 0} />}
        {withNumbers && summary && <HomeNumbers summary={summary} />}

        <div className={cn('grid gap-8 xl:items-start', withNumbers && 'xl:grid-cols-[minmax(0,1fr)_21rem]')}>
          <div className="min-w-0 space-y-8 empty:hidden">
            {/* Only once something was brought in: before that, the paste box above is the only step. */}
            {loaded && !untouchedWorkspace && canMake && (
              <SetupChecklist clipsReady={completed} approved={approved} toPick={untouched(recordings).length > 0} making={(summary?.inProgress ?? 0) > 0} />
            )}
            <PipelineList />
            <GoingOutList rows={queue} busy={cancelling} canCancel={canSchedule} onCancel={(row) => void cancelPosts(row)} />
            <LatestClipsWall clips={latest} />
            {loaded && !untouchedWorkspace && (
              <p className="text-sm text-muted-foreground">
                Looking for a stream? <Link href="/sources" className="text-foreground underline underline-offset-4">See all recordings</Link>
              </p>
            )}
          </div>
          {withNumbers && (
            <aside aria-label="Your progress" className="min-w-0 space-y-8 xl:sticky xl:top-20">
              <OnAirWeek compact clips={momentum} approved={approved} />
              <TopClipCard />
            </aside>
          )}
        </div>
      </PageStack>
    </AppShell>
  );
}
