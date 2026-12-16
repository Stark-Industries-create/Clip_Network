'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ArrowUpRight, CalendarDays, ChevronLeft, ChevronRight, Send, X } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { AppShell } from '@/components/layout/AppShell';
import { PublishTabs } from '@/components/layout/PublishTabs';
import { AutopilotButton } from '@/components/AutopilotButton';
import { Button } from '@/components/ui/button';
import { StatusBadge, statusTone, TONE_CLASSES, type StatusTone } from '@/components/ui/status-badge';
import { useAuth } from '@/components/providers/AuthProvider';
import { PostEditor, timeZoneName } from '@/components/publishing/PostEditor';
import { PostList } from '@/components/publishing/PostList';
import { apiRequest } from '@/lib/saas-types';
import { humanize, friendlyError } from '@/lib/humanize';
import { aspectOf, isLandscapeFormat } from '@/lib/formats';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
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
  const [items, setItems] = useState<CalendarItem[]>([]);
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

  const load = useCallback(async () => {
    if (!token || !days.length) return;
    const from = days[0]!.toISOString();
    const to = addDays(days[days.length - 1]!, 1).toISOString();
    const query = new URLSearchParams({ from, to, ...(accountId ? { accountId } : {}), ...(campaignId ? { campaignId } : {}) });
    const res = await apiRequest<CalendarItem[]>(`/api/v1/calendar?${query.toString()}`, { token });
    if (res.ok && res.json.data) {
      setItems(res.json.data);
      setState('ready');
    } else {
      setState('error');
    }
  }, [token, days, accountId, campaignId]);

  // The list view loads its own posts.
  useEffect(() => { if (view !== 'list') void load(); }, [load, view]);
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

  async function moveTo(item: CalendarItem, day: Date) {
    if (!token) return;
    const current = new Date(item.at);
    const target = new Date(day.getFullYear(), day.getMonth(), day.getDate(), current.getHours(), current.getMinutes());
    if (sameDay(current, target)) return;
    if (target.getTime() < Date.now()) {
      notify('That time has passed. Pick a later day.', 'error');
      return;
    }
    const res = await apiRequest(`/api/v1/publish-queue/${item.id}`, { method: 'PATCH', token, body: { scheduledFor: target.toISOString() } });
    if (!res.ok) {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not move this post.', 'error');
      return;
    }
    notify(`Moved to ${target.toLocaleString()}.`, 'success');
    await load();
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
    .filter((i) => !i.publishedAt && !needsFix.includes(i) && new Date(i.at).getTime() >= Date.now())
    .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime())
    .slice(0, 5);
  const shortWhen = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const postButton = (item: CalendarItem) => (
    <li key={item.id}>
      <button type="button" onClick={() => setSelectedId(item.id)}
        className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors duration-150 ease-out hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none">
        <span aria-hidden="true" className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${TONE_CLASSES[postTone(item)].dot}`} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{item.clip.title}</span>
          <span className="block truncate text-muted-foreground">{shortWhen(item.at)} · {humanize(item.platform)}</span>
        </span>
      </button>
    </li>
  );

  return (
    <AppShell
      title="Calendar"
      subtitle="When each post goes out, and what happened."
      actions={
        <>
          <AutopilotButton />
          <Button size="sm" asChild>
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

          {view === 'list' ? <PostList /> : (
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
              <div className="grid min-w-[44rem] grid-cols-7 overflow-hidden rounded-lg border border-border">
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
                                onClick={() => setSelectedId(item.id)}
                                aria-pressed={selectedId === item.id}
                                title={draggable ? `${postLabel(item)}. Drag to another day to move it.` : postLabel(item)}
                                className={`w-full rounded border px-1.5 py-1 text-left text-xs leading-tight transition-colors hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${TONE_CLASSES[tone].badge} ${selectedId === item.id ? 'ring-2 ring-ring' : ''} ${draggable ? 'cursor-grab' : ''}`}>
                                <span className="flex items-center gap-1">
                                  <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${TONE_CLASSES[tone].dot}`} />
                                  <span className="font-mono">{new Date(item.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                                  <span className="truncate font-medium">{humanize(item.platform)}</span>
                                </span>
                                <span className="block truncate text-foreground/80">{item.clip.title}</span>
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

            <aside className="rounded-xl border border-border surface p-4" aria-live="polite">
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
                        <ul className="-mx-2 space-y-0.5">{needsFix.slice(0, 5).map(postButton)}</ul>
                        {needsFix.length > 5 && (
                          <Button size="sm" variant="ghost" className="mt-1 h-7 px-2 text-xs" onClick={() => setView('list')}>See all in the list</Button>
                        )}
                      </section>
                    )}
                    {upNext.length > 0 && (
                      <section aria-labelledby="calendar-up-next">
                        <SectionTitle id="calendar-up-next" as="h3" title="Up next" className="mb-1.5 text-sm" />
                        <ul className="-mx-2 space-y-0.5">{upNext.map(postButton)}</ul>
                      </section>
                    )}
                    <p className="text-xs text-muted-foreground">Select a post to see its details, change it or cancel it.</p>
                  </div>
                )
              ) : (
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <Link href={`/clips/${selected.clip.id}`} className="line-clamp-2 text-sm font-medium hover:text-primary">{selected.clip.title}</Link>
                      <p className="text-xs text-muted-foreground">{selected.clip.creatorName} · {selected.account.accountName} ({humanize(selected.platform)})</p>
                    </div>
                    <Button size="sm" variant="ghost" className="h-7 w-7 p-0" aria-label="Close" onClick={() => setSelectedId(null)}><X className="h-4 w-4" /></Button>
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
                  <Button asChild size="sm" variant="outline" className="w-full">
                    <Link href={`/clips/${selected.clip.id}`}>Open clip <ArrowUpRight className="ml-1 h-3.5 w-3.5" aria-hidden="true" /></Link>
                  </Button>
                  <PostEditor post={selected} canSchedule={canSchedule} onSaved={load} />
                </div>
              )}
            </aside>
          </div>
          </>
          )}
        </Section>
      </PageStack>
    </AppShell>
  );
}
