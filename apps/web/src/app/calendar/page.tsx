'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ArrowUpRight, CalendarDays, ChevronLeft, ChevronRight, Loader2, RotateCcw, Send, X } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { AppShell } from '@/components/layout/AppShell';
import { PublishTabs } from '@/components/layout/PublishTabs';
import { AutopilotButton } from '@/components/AutopilotButton';
import { Button } from '@/components/ui/button';
import { StatusBadge, statusTone, TONE_CLASSES, type StatusTone } from '@/components/ui/status-badge';
import { useAuth } from '@/components/providers/AuthProvider';
import { EDITABLE_POST_STATUSES, PostEditor, timeZoneName } from '@/components/publishing/PostEditor';
import { PostList } from '@/components/publishing/PostList';
import { publishNow } from '@/components/publishing/publish-now';
import { useConfirm } from '@/components/ui/dialog';
import { refreshEvery, SLOW_MS } from '@/lib/calendar-refresh';
import { maybeLive } from '@/lib/clip-page';
import { usePolling } from '@/lib/use-polling';
import { apiRequest } from '@/lib/saas-types';
import { humanize, friendlyError } from '@/lib/humanize';
import { aspectOf, isLandscapeFormat } from '@/lib/formats';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { PlatformIcon } from '@/components/ui/profile-photo';
import { PageStack, Section, SectionTitle } from '@/components/ui/section';

interface CalendarItem {
  id: string;
  status: string;
  platform: string;
  captionText: string;
  errorMessage: string | null;
  at: string;
  scheduledFor: string | null;
  publishedAt: string | null;
  editable: boolean;
  /** Uploaded to YouTube, which publishes it at its time. */
  onYouTube?: boolean;
  /** Platform holding the post until its time (it publishes it itself). */
  heldBy?: string | null;
  clip: { id: string; title: string; durationSec: number; approvalStatus: string; creatorName: string; thumbnailUrl: string | null; outputFormat?: string };
  account: { id: string; platform: string; accountName: string; accountHandle: string; avatarUrl: string | null };
}

type View = 'month' | 'week' | 'list';
const viewFromParam = (v: string | null): View => (v === 'week' || v === 'list' ? v : 'month');
const VIEW_LABELS: Record<View, string> = { month: 'Month', week: 'Week', list: 'List' };

const DAY_MS = 86_400_000;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Midnight (viewer's time zone) of the Monday on or before `d`. */
function startOfWeek(d: Date) {
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const offset = (day.getDay() + 6) % 7;
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() - offset);
}
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/**
 * The shared status colour for a post. A post a platform is holding until its time is on its way, and so
 * is one handed to the platform (SUBMITTED), so both take the scheduled colour.
 */
function postTone(item: Pick<CalendarItem, 'status' | 'heldBy'>): StatusTone {
  if (item.heldBy || item.status === 'SUBMITTED') return 'info';
  return statusTone(item.status);
}

/** What each colour on the calendar means, in the shared status colours. */
const LEGEND: { tone: StatusTone; label: string }[] = [
  { tone: statusTone('SCHEDULED'), label: 'Scheduled or posting' },
  { tone: statusTone('AWAITING_APPROVAL'), label: 'Awaiting approval' },
  { tone: statusTone('PUBLISHED'), label: 'Published' },
  { tone: statusTone('FAILED'), label: 'Failed or blocked' },
];

/** The words for a post's status, on the calendar and in its details. */
const postLabel = (item: Pick<CalendarItem, 'status' | 'heldBy'>) =>
  (item.heldBy ? `On ${item.heldBy}, goes live at this time` : humanize(item.status));

/**
 * Publishing calendar: every post placed at the time it went out or is set to go out, by month or week.
 * Drag a post that has not gone out to another day to move it (same time of day); click it to change
 * its caption or time, or cancel it. The list view (`?view=list`) shows every post in a table, with
 * publish and retry actions.
 */
// useSearchParams needs a Suspense boundary for the static build.
export default function PublishingCalendarPage() {
  return <Suspense fallback={null}><PublishingCalendar /></Suspense>;
}

function PublishingCalendar() {
  const { token, notify, permissions } = useAuth();
  const canSchedule = permissions.includes('post.schedule');
  // Sending a post now is for members and up, the only roles that can both schedule and edit.
  const canPublish = canSchedule && permissions.includes('clip.edit');
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const viewParam = searchParams.get('view');
  const [view, setViewState] = useState<View>(() => viewFromParam(viewParam));
  useEffect(() => {
    setViewState(viewFromParam(viewParam));
  }, [viewParam]);
  const setView = (next: View) => {
    setViewState(next);
    const params = new URLSearchParams(searchParams.toString());
    if (next === 'month') params.delete('view');
    else params.set('view', next);
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  };
  const [anchor, setAnchor] = useState(() => new Date());
  const [loaded, setItems] = useState<CalendarItem[]>([]);
  // Changes shown before the server answers, by post: its new fields, or null for a post that was cancelled.
  const [changes, setChanges] = useState<Record<string, Partial<CalendarItem> | null>>({});
  const items = useMemo(() => loaded.flatMap((item) => {
    const change = changes[item.id];
    return change === null ? [] : [change ? { ...item, ...change } : item];
  }), [loaded, changes]);
  // Posts with a request on its way, so a second press does nothing.
  const working = useRef(new Set<string>());
  // Only the newest answer counts: an older one must not bring back what a later one already changed.
  const asked = useRef(0);
  // The caption and time of a failed post are folded away; open, its Save is the main button instead of Try again.
  const [editing, setEditing] = useState(false);
  const { confirm, dialog } = useConfirm();
  // The list view shows a main button of its own while it is empty.
  const [listActs, setListActs] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [accounts, setAccounts] = useState<{ id: string; accountName: string; platform: string }[]>([]);
  const [campaigns, setCampaigns] = useState<{ id: string; name: string }[]>([]);
  const [accountId, setAccountId] = useState('');
  const [campaignId, setCampaignId] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);

  const days = useMemo(() => {
    if (view === 'week') {
      const start = startOfWeek(anchor);
      return Array.from({ length: 7 }, (_, i) => addDays(start, i));
    }
    const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    const start = startOfWeek(first);
    const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
    const count = Math.ceil((Math.round((last.getTime() - start.getTime()) / DAY_MS) + 1) / 7) * 7;
    return Array.from({ length: count }, (_, i) => addDays(start, i));
  }, [view, anchor]);

  const load = useCallback(async (quiet = false) => {
    if (!token || !days.length) return;
    const turn = ++asked.current;
    const from = days[0]!.toISOString();
    const to = addDays(days[days.length - 1]!, 1).toISOString();
    const query = new URLSearchParams({ from, to, ...(accountId ? { accountId } : {}), ...(campaignId ? { campaignId } : {}) });
    const res = await apiRequest<CalendarItem[]>(`/api/v1/calendar?${query.toString()}`, { token });
    if (turn !== asked.current) return;
    if (res.ok && res.json.data) {
      setItems(res.json.data);
      setState('ready');
    } else if (!quiet) {
      // A refresh nobody asked for stays silent when it fails: the posts on screen are still right, and it asks again.
      setState('error');
    }
  }, [token, days, accountId, campaignId]);

  // A change can take a while to save; what is read after it is the month on screen by then, not the one it began in.
  const latestLoad = useRef(load);
  latestLoad.current = load;

  // The list view loads its own posts.
  useEffect(() => { if (view !== 'list') void load(); }, [load, view]);
  // A post going out (or failing) changes here when it happens. Not while a change is on its way: the answer could
  // be from before it.
  const every = refreshEvery(items);
  usePolling(() => (working.current.size ? undefined : load(true)), every ?? SLOW_MS, view !== 'list' && every !== null);
  useEffect(() => {
    if (!token) return;
    void apiRequest<{ id: string; accountName: string; platform: string }[]>('/api/v1/social-accounts', { token })
      .then((res) => { if (res.ok && res.json.data) setAccounts(res.json.data); });
    void apiRequest<{ id: string; name: string; isCreatorDefault?: boolean }[]>('/api/v1/campaigns', { token })
      .then((res) => { if (res.ok && res.json.data) setCampaigns(res.json.data.filter((c) => !c.isCreatorDefault)); });
  }, [token]);

  const byDay = useMemo(() => {
    const map = new Map<string, CalendarItem[]>();
    for (const item of items) {
      const d = new Date(item.at);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      map.set(key, [...(map.get(key) ?? []), item]);
    }
    return map;
  }, [items]);
  const selected = items.find((i) => i.id === selectedId) ?? null;

  const show = (id: string, change: Partial<CalendarItem> | null) => setChanges((now) => ({ ...now, [id]: change }));
  const settle = (id: string) => setChanges(({ [id]: _settled, ...rest }) => rest);
  // Written into the loaded posts once the server agreed, so a failed refresh never shows the old state again (and
  // never offers "Try again" for a post that went out).
  const keep = (id: string, change: Partial<CalendarItem>) => setItems((now) => now.map((i) => (i.id === id ? { ...i, ...change } : i)));

  async function moveTo(item: CalendarItem, day: Date) {
    if (!token || working.current.has(item.id)) return;
    const current = new Date(item.at);
    const target = new Date(day.getFullYear(), day.getMonth(), day.getDate(), current.getHours(), current.getMinutes());
    if (sameDay(current, target)) return;
    if (target.getTime() < Date.now()) {
      notify('That time has passed. Pick a later day.', 'error');
      return;
    }
    working.current.add(item.id);
    show(item.id, { at: target.toISOString(), scheduledFor: target.toISOString() });
    const res = await apiRequest(`/api/v1/publish-queue/${item.id}`, { method: 'PATCH', token, body: { scheduledFor: target.toISOString() } });
    if (res.ok) {
      keep(item.id, { at: target.toISOString(), scheduledFor: target.toISOString() });
      notify(`Moved to ${target.toLocaleString()}.`, 'success');
    } else notify(typeof res.json.error === 'string' ? res.json.error : 'Could not move this post.', 'error');
    await latestLoad.current(true);
    settle(item.id);
    working.current.delete(item.id);
  }

  /** Sends a failed post again. It shows as posting from the press, and ends as posted or with the reason it failed. */
  async function tryAgain(item: CalendarItem) {
    if (!token || working.current.has(item.id)) return;
    if (maybeLive(item) && !await confirm({
      title: 'Is it already there?',
      description: `${item.account.accountName} did not confirm the post, so it may be live. Look at the account first, or it can end up there twice.`,
      confirmLabel: 'Post again', cancelLabel: 'Not now',
    })) return;
    if (working.current.has(item.id)) return;
    working.current.add(item.id);
    setEditing(false);
    show(item.id, { status: 'PUBLISHING', errorMessage: null, editable: false });
    const result = await publishNow(token, item);
    if (result.ok) keep(item.id, { status: 'PUBLISHING', errorMessage: null, editable: false });
    notify(result.message, result.ok ? 'success' : 'error');
    await latestLoad.current(true);
    settle(item.id);
    working.current.delete(item.id);
  }

  /**
   * Takes a post off the calendar. The clip itself is kept, but the post is gone, so it is asked first (the post
   * editor already makes this two steps; a single tap in the list sat right next to the row button).
   */
  async function cancelPost(item: CalendarItem) {
    if (!token || working.current.has(item.id)) return;
    const sure = await confirm({
      title: 'Cancel this post?',
      description: `The ${humanize(item.platform)} post of “${item.clip.title}” comes off the calendar. The clip is kept, so you can post it again later.`,
      confirmLabel: 'Cancel post', cancelLabel: 'Keep it', destructive: true,
    });
    if (!sure) return;
    working.current.add(item.id);
    show(item.id, null);
    const res = await apiRequest(`/api/v1/publish-queue/${item.id}/cancel`, { method: 'POST', token, body: {} });
    if (res.ok) notify('Post cancelled. The clip is kept, so you can post it later.', 'success');
    else {
      settle(item.id);
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not cancel this post. Try again.', 'error');
    }
    await latestLoad.current(true);
    working.current.delete(item.id);
  }

  function select(id: string) {
    setSelectedId(id);
    setEditing(false);
    // On a phone the details are below the whole month: bring them up, or the press seems to do nothing.
    requestAnimationFrame(() => {
      const box = panel.current?.getBoundingClientRect();
      if (!box || (box.top < window.innerHeight - 120 && box.bottom > 120)) return;
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      panel.current?.scrollIntoView({ block: 'start', behavior: still ? 'auto' : 'smooth' });
    });
  }

  const title = view === 'month'
    ? anchor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
    : `${days[0]!.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} – ${days[6]!.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  const step = (dir: number) => setAnchor((a) => (view === 'month'
    ? new Date(a.getFullYear(), a.getMonth() + dir, 1) : addDays(a, 7 * dir)));
  const today = new Date();
  // What the side panel offers when no post is selected: posts that need fixing, then the next ones out.
  const needsFix = items.filter((i) => i.status === 'FAILED' || i.status === 'BLOCKED');
  const upNext = items
    .filter((i) => !i.publishedAt && !needsFix.includes(i) && (i.status === 'PUBLISHING' || new Date(i.at).getTime() >= Date.now()))
    .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime())
    .slice(0, 5);
  const shortWhen = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  // A failed post of an approved clip can go out again as it is; one whose clip changed has to be approved first.
  const canRetry = canPublish && selected?.status === 'FAILED' && selected.clip.approvalStatus === 'APPROVED';
  // One lime button at a time: the open post's own action, or the step an empty view offers, before "Post a clip".
  const actsElsewhere = view === 'list' ? listActs
    : selected ? canRetry || (canSchedule && EDITABLE_POST_STATUSES.includes(selected.status))
      : state === 'ready' && items.length === 0;
  const postButton = (item: CalendarItem, cancellable = false) => (
    <li key={item.id} className="flex items-center gap-1">
      <button type="button" onClick={() => select(item.id)}
        className="flex min-h-10 min-w-0 flex-1 items-start gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors duration-150 ease-out hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none">
        <span aria-hidden="true" className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${TONE_CLASSES[postTone(item)].dot}`} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{item.clip.title}</span>
          <span className="block truncate text-muted-foreground">{item.status === 'PUBLISHING' ? 'Posting now' : shortWhen(item.at)} · {humanize(item.platform)}</span>
        </span>
      </button>
      {cancellable && canSchedule && item.editable && (
        <Button variant="outline" className="h-10 shrink-0 px-3 text-xs" onClick={() => void cancelPost(item)}
          aria-label={`Cancel the ${humanize(item.platform)} post of ${item.clip.title}`}>Cancel post</Button>
      )}
    </li>
  );

  return (
    <AppShell
      title="Calendar"
      subtitle="When each post goes out, and what happened."
      actions={
        <>
          <AutopilotButton />
          <Button size="sm" variant={actsElsewhere ? 'outline' : 'default'} asChild>
            <Link href="/clips?status=ready"><Send className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> Post a clip</Link>
          </Button>
        </>
      }
    >
      <PublishTabs />
      <PageStack>
        <Section
          id="calendar"
          title={view === 'list' ? 'All posts' : title}
          // The time zone next to the month, where the eye is when reading times, not only in the note below.
          count={view === 'list' ? undefined : <><span className="sr-only">, times in </span>{timeZoneName()}</>}
          action={
            <div className="flex rounded-md border border-border" role="group" aria-label="View">
              {(['month', 'week', 'list'] as const).map((v) => (
                <Button key={v} size="sm" variant={view === v ? 'selected' : 'ghost'} className="rounded-none first:rounded-l-md last:rounded-r-md"
                  aria-pressed={view === v} onClick={() => setView(v)}>{VIEW_LABELS[v]}</Button>
              ))}
            </div>
          }
        >
          {view !== 'list' && (
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" aria-label="Previous" onClick={() => step(-1)}><ChevronLeft className="h-4 w-4" /></Button>
              <Button size="sm" variant="outline" onClick={() => setAnchor(new Date())}>Today</Button>
              <Button size="sm" variant="outline" aria-label="Next" onClick={() => step(1)}><ChevronRight className="h-4 w-4" /></Button>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <Select aria-label="Account" className="h-9 rounded-md border border-border bg-background px-2 text-xs" value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}>
                  <option value="">All accounts</option>
                  {accounts.map((a) => <option key={a.id} value={a.id}>{a.accountName} ({humanize(a.platform)})</option>)}
                </Select>
                <Select aria-label="Campaign" className="h-9 rounded-md border border-border bg-background px-2 text-xs" value={campaignId}
                  onChange={(e) => setCampaignId(e.target.value)}>
                  <option value="">All campaigns</option>
                  {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </div>
            </div>
          )}

          {view === 'list' ? <PostList onOwnAction={setListActs} /> : (
          <>

          {state === 'error' && (
            <div role="alert" className="flex items-center gap-3 text-sm">
              <span>Could not load the calendar.</span>
              <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
            </div>
          )}
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
            <div className="min-w-0 overflow-x-auto">
              {state === 'loading' && <p role="status" className="sr-only">Loading posts…</p>}
              {/* Phones: the seven-column grid would scroll sideways, so the same posts show as a list by day. */}
              <div className="sm:hidden">
                {state === 'loading' ? (
                  <div className="space-y-2">{[0, 1, 2].map((n) => <Skeleton key={n} className="h-12 w-full rounded-md" />)}</div>
                ) : (() => {
                  const listed = days.filter((day) => (byDay.get(`${day.getFullYear()}-${day.getMonth()}-${day.getDate()}`) ?? []).length > 0
                    && (view !== 'month' || day.getMonth() === anchor.getMonth()));
                  if (listed.length === 0) {
                    return <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">No posts {view === 'month' ? 'this month' : 'this week'}.</p>;
                  }
                  return (
                    <div className="space-y-4">
                      {listed.map((day) => (
                        <section key={day.toISOString()} aria-label={day.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}>
                          <h3 className={`mb-1 text-xs font-medium ${sameDay(day, today) ? 'text-foreground' : 'text-muted-foreground'}`}>
                            {day.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}{sameDay(day, today) ? ' · Today' : ''}
                          </h3>
                          <ul className="space-y-1 rounded-lg border border-border p-1">
                            {(byDay.get(`${day.getFullYear()}-${day.getMonth()}-${day.getDate()}`) ?? []).map((item) => postButton(item, true))}
                          </ul>
                        </section>
                      ))}
                    </div>
                  );
                })()}
              </div>
              <div className="hidden min-w-[44rem] grid-cols-7 overflow-hidden rounded-lg border border-border sm:grid">
                {WEEKDAYS.map((d) => (
                  <div key={d} className="border-b border-border bg-muted/40 px-2 py-1.5 text-xs font-medium text-muted-foreground">{d}</div>
                ))}
                {days.map((day) => {
                  const key = `${day.getFullYear()}-${day.getMonth()}-${day.getDate()}`;
                  const dayItems = byDay.get(key) ?? [];
                  const outside = view === 'month' && day.getMonth() !== anchor.getMonth();
                  const past = addDays(day, 1).getTime() <= Date.now();
                  return (
                    <div key={key}
                      className={`border-b border-r border-border p-1.5 ${view === 'week' ? 'min-h-[22rem]' : 'min-h-[7.5rem]'} ${outside ? 'bg-muted/20' : ''} ${dragId && !past ? 'hover:bg-primary/5' : ''}`}
                      onDragOver={(e) => { if (dragId && !past) e.preventDefault(); }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const item = items.find((i) => i.id === dragId);
                        setDragId(null);
                        if (item) void moveTo(item, day);
                      }}>
                      <div className={`mb-1 text-xs ${sameDay(day, today) ? 'font-semibold text-primary' : outside ? 'text-muted-foreground' : 'text-muted-foreground'}`}>
                        {day.getDate()}
                      </div>
                      {state === 'loading' ? (
                        <Skeleton className="h-5 w-full rounded" />
                      ) : (
                      <ul className="space-y-1">
                        {dayItems.map((item) => {
                          const draggable = canSchedule && item.editable;
                          const tone = postTone(item);
                          return (
                            <li key={item.id}>
                              {/* Styled as a status badge in the post's colour (see the legend); clicking opens its details. */}
                              <button type="button" draggable={draggable}
                                onDragStart={() => setDragId(item.id)} onDragEnd={() => setDragId(null)}
                                onClick={() => select(item.id)}
                                aria-pressed={selectedId === item.id}
                                title={draggable ? `${postLabel(item)}. Drag to another day to move it.` : postLabel(item)}
                                className={`w-full rounded border px-1.5 py-1 text-left text-xs leading-tight transition-colors hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${TONE_CLASSES[tone].badge} ${selectedId === item.id ? 'ring-2 ring-ring' : ''} ${draggable ? 'cursor-grab' : ''}`}>
                                <span className="flex items-start gap-1.5">
                                  {/* The clip's own frame, so a busy day reads as pictures, not lines of text. */}
                                  {item.clip.thumbnailUrl && (
                                    // eslint-disable-next-line @next/next/no-img-element -- platform thumbnails come from several hosts
                                    <img src={item.clip.thumbnailUrl} alt="" loading="lazy" className="h-9 w-5 shrink-0 rounded-sm object-cover" />
                                  )}
                                  <span className="min-w-0 flex-1">
                                    <span className="flex items-center gap-1">
                                      <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${TONE_CLASSES[tone].dot}`} />
                                      <span className="font-mono">{new Date(item.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                                      <PlatformIcon platform={item.platform} className="h-3 w-3 shrink-0" />
                                      <span className="sr-only">{humanize(item.platform)}</span>
                                    </span>
                                    <span className="block truncate text-foreground/80">{item.clip.title}</span>
                                  </span>
                                </span>
                                <span className="sr-only">, {postLabel(item)}</span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                      )}
                    </div>
                  );
                })}
              </div>
              {/* Legend and how-to sit under the grid so the calendar starts near the top. */}
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
                <ul aria-label="What the colours mean" className="flex flex-wrap gap-x-4 gap-y-1.5">
                  {LEGEND.map((entry) => (
                    <li key={entry.label} className="flex items-center gap-1.5">
                      <span aria-hidden="true" className={`h-2 w-2 rounded-full ${TONE_CLASSES[entry.tone].dot}`} />
                      {entry.label}
                    </li>
                  ))}
                </ul>
                <p>
                  Times are in your time zone ({timeZoneName()}).{' '}
                  {canSchedule ? 'Drag a post that has not gone out to another day to move it.' : 'Your role can view the calendar but not move posts.'}
                </p>
              </div>
            </div>

            <aside ref={panel} className="scroll-mt-20 rounded-xl border border-border surface p-4" aria-live="polite">
              {!selected ? (
                state === 'ready' && items.length === 0 ? (
                  <EmptyState
                    compact
                    className="border-0 px-0"
                    icon={CalendarDays}
                    title={`Nothing in this ${view}`}
                    description="Approve a clip to give it a posting time, or post one now."
                    action={{ label: 'Review clips', href: '/approvals' }}
                    secondary={{ label: 'Post a clip', href: '/clips?status=ready' }}
                  />
                ) : (
                  <div className="space-y-4">
                    {needsFix.length > 0 && (
                      <section aria-labelledby="calendar-needs-fixing">
                        <SectionTitle id="calendar-needs-fixing" as="h3" title="Needs fixing" count={needsFix.length} className="mb-1.5 text-sm" />
                        <ul className="-mx-2 space-y-0.5">{needsFix.slice(0, 5).map((item) => postButton(item))}</ul>
                        {needsFix.length > 5 && (
                          <Button size="sm" variant="ghost" className="mt-1 h-7 px-2 text-xs" onClick={() => setView('list')}>See all in the list</Button>
                        )}
                      </section>
                    )}
                    {upNext.length > 0 && (
                      <section aria-labelledby="calendar-up-next">
                        <SectionTitle id="calendar-up-next" as="h3" title="Up next" className="mb-1.5 text-sm" />
                        <ul className="-mx-2 space-y-0.5">{upNext.map((item) => postButton(item, true))}</ul>
                      </section>
                    )}
                    <p className="text-xs text-muted-foreground">Select a post to see its details or change it.</p>
                  </div>
                )
              ) : (
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <Link href={`/clips/${selected.clip.id}`} className="line-clamp-2 text-sm font-medium hover:text-primary">{selected.clip.title}</Link>
                      <p className="text-xs text-muted-foreground">{selected.clip.creatorName} · {selected.account.accountName} ({humanize(selected.platform)})</p>
                    </div>
                    <Button size="sm" variant="ghost" className="h-7 w-7 p-0 pointer-coarse:h-11 pointer-coarse:w-11" aria-label="Close" onClick={() => setSelectedId(null)}><X className="h-4 w-4" aria-hidden /></Button>
                  </div>
                  {selected.clip.thumbnailUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={selected.clip.thumbnailUrl} alt="" className={`${isLandscapeFormat(selected.clip.outputFormat) ? 'w-40' : 'w-24'} rounded object-cover`}
                      style={{ aspectRatio: aspectOf(selected.clip.outputFormat) }} onError={(event) => { event.currentTarget.hidden = true; }} />
                  )}
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <StatusBadge tone={postTone(selected)} dot>{postLabel(selected)}</StatusBadge>
                    {selected.clip.approvalStatus !== 'APPROVED' && (
                      <StatusBadge status={selected.clip.approvalStatus} size="sm">Clip: {humanize(selected.clip.approvalStatus).toLowerCase()}</StatusBadge>
                    )}
                  </div>
                  <p className="text-xs">
                    {selected.publishedAt ? `Posted ${new Date(selected.publishedAt).toLocaleString()}` : `Set for ${new Date(selected.at).toLocaleString()}`}
                  </p>
                  {selected.errorMessage && <p className={`text-xs ${TONE_CLASSES[postTone(selected)].text}`}>{friendlyError(selected.errorMessage, 'This post did not go out. Try again in a minute, or reconnect the account on Social accounts.')}</p>}
                  {/* Gone while the form is open: it would send the old caption and lose the new one. */}
                  {canRetry && !editing && (
                    <Button className="h-10 w-full" onClick={() => void tryAgain(selected)}>
                      <RotateCcw className="h-4 w-4" aria-hidden="true" /> Try again
                    </Button>
                  )}
                  {selected.status === 'PUBLISHING' && (
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden="true" /> Posting now. You can leave this page.
                    </p>
                  )}
                  <Button asChild size="sm" variant="outline" className="w-full">
                    <Link href={`/clips/${selected.clip.id}`}>Open clip <ArrowUpRight className="ml-1 h-3.5 w-3.5" aria-hidden="true" /></Link>
                  </Button>
                  {canRetry ? (
                    <details key={selected.id} open={editing} onToggle={(event) => setEditing(event.currentTarget.open)}>
                      <summary className="flex min-h-10 cursor-pointer items-center rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Change caption or time</summary>
                      <div className="pt-2"><PostEditor post={selected} canSchedule={canSchedule} onSaved={() => { setEditing(false); return latestLoad.current(); }} /></div>
                    </details>
                  ) : <PostEditor post={selected} canSchedule={canSchedule} onSaved={() => latestLoad.current()} />}
                </div>
              )}
            </aside>
          </div>
          </>
          )}
        </Section>
      </PageStack>
      {dialog}
    </AppShell>
  );
}
