'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { AutopilotButton } from '@/components/AutopilotButton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { PostEditor, timeZoneName } from '@/components/publishing/PostEditor';
import { PostList } from '@/components/publishing/PostList';
import { apiRequest } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { aspectOf, isLandscapeFormat } from '@/lib/formats';
import { Select } from '@/components/ui/select';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';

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

function statusTone(status: string) {
  if (status.startsWith('PUBLISHED')) return 'border-success/40 bg-success/10';
  if (status === 'FAILED' || status === 'BLOCKED') return 'border-destructive/40 bg-destructive/10';
  if (status === 'SCHEDULED') return 'border-primary/40 bg-primary/10';
  return 'border-border bg-muted/40';
}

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

  return (
    <AppShell
      title="Calendar"
      subtitle="Every post to your accounts: when it goes out and what happened."
      breadcrumb="DISTRIBUTION / CALENDAR"
      actions={<AutopilotButton />}
    >
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {view !== 'list' && (
          <>
            <Button size="sm" variant="outline" aria-label="Previous" onClick={() => step(-1)}><ChevronLeft className="h-4 w-4" /></Button>
            <Button size="sm" variant="outline" onClick={() => setAnchor(new Date())}>Today</Button>
            <Button size="sm" variant="outline" aria-label="Next" onClick={() => step(1)}><ChevronRight className="h-4 w-4" /></Button>
            <h2 className="ml-2 font-display text-base font-semibold">{title}</h2>
          </>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {view !== 'list' && (
            <>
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
            </>
          )}
          <div className="flex rounded-md border border-border" role="group" aria-label="View">
            {(['month', 'week', 'list'] as const).map((v) => (
              <Button key={v} size="sm" variant={view === v ? 'default' : 'ghost'} className="rounded-none first:rounded-l-md last:rounded-r-md"
                aria-pressed={view === v} onClick={() => setView(v)}>{VIEW_LABELS[v]}</Button>
            ))}
          </div>
        </div>
      </div>

      {view === 'list' ? <PostList /> : (
      <>

      {state === 'error' && (
        <div role="alert" className="mb-4 flex items-center gap-3 text-sm">
          <span>Could not load the calendar.</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {state === 'loading' && (
        <SkeletonRegion label="Loading posts" className="mb-4">
          <Skeleton className="h-96 w-full rounded-xl" />
        </SkeletonRegion>
      )}
      {state === 'ready' && items.length === 0 && (
        <p className="mb-4 text-sm text-muted-foreground">
          Nothing is scheduled or posted in this {view}. Approve a clip with a posting time, or set a time on a post in the{' '}
          <Link className="text-primary underline" href="/approvals">Approval queue</Link>.
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
        <div className="overflow-x-auto">
          <div className="grid min-w-[44rem] grid-cols-7 overflow-hidden rounded-lg border border-border">
            {WEEKDAYS.map((d) => (
              <div key={d} className="border-b border-border bg-muted/40 px-2 py-1.5 text-[11px] font-medium text-muted-foreground">{d}</div>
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
                  <div className={`mb-1 text-[11px] ${sameDay(day, today) ? 'font-semibold text-primary' : outside ? 'text-muted-foreground/60' : 'text-muted-foreground'}`}>
                    {day.getDate()}
                  </div>
                  <ul className="space-y-1">
                    {dayItems.map((item) => {
                      const draggable = canSchedule && item.editable;
                      return (
                        <li key={item.id}>
                          <button type="button" draggable={draggable}
                            onDragStart={() => setDragId(item.id)} onDragEnd={() => setDragId(null)}
                            onClick={() => setSelectedId(item.id)}
                            title={draggable ? 'Drag to another day to move it' : undefined}
                            className={`w-full rounded border px-1.5 py-1 text-left text-[11px] leading-tight ${statusTone(item.heldBy ? 'SCHEDULED' : item.status)} ${selectedId === item.id ? 'ring-2 ring-primary' : ''} ${draggable ? 'cursor-grab' : ''}`}>
                            <span className="font-mono">{new Date(item.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>{' '}
                            <span className="font-medium">{humanize(item.platform)}</span>
                            <span className="block truncate text-muted-foreground">{item.clip.title}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">
            Times are in your time zone ({timeZoneName()}).{' '}
            {canSchedule ? 'Drag a post that has not gone out to another day to move it.' : 'Your role can view the calendar but not move posts.'}
          </p>
        </div>

        <aside className="rounded-lg border border-border bg-card p-4" aria-live="polite">
          {!selected ? (
            <p className="text-xs text-muted-foreground">Select a post to see its details.</p>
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
                  style={{ aspectRatio: aspectOf(selected.clip.outputFormat) }} />
              )}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge variant="outline">{selected.heldBy ? `On ${selected.heldBy}, goes live at this time` : humanize(selected.status)}</Badge>
                {selected.clip.approvalStatus !== 'APPROVED' && <span className="text-muted-foreground">Clip not approved yet</span>}
              </div>
              <p className="text-xs">
                {selected.publishedAt ? `Posted ${new Date(selected.publishedAt).toLocaleString()}` : `Set for ${new Date(selected.at).toLocaleString()}`}
              </p>
              {selected.errorMessage && <p className="text-xs text-warning">{selected.errorMessage}</p>}
              <PostEditor post={selected} canSchedule={canSchedule} onSaved={load} />
            </div>
          )}
        </aside>
      </div>
      </>
      )}
    </AppShell>
  );
}
