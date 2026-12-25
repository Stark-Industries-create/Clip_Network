'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, Bell, CheckSquare, CreditCard, Scissors, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { cn } from '@/lib/utils';
import { SkeletonLines, SkeletonRegion } from '@/components/ui/skeleton';
import { CHANGELOG, CHANGELOG_SEEN_KEY, unseenEntries } from '@/lib/changelog';

type NotificationItem = {
  id: string; kind: string; title: string; body: string; link: string | null; readAt: string | null; createdAt: string;
};
type NotificationList = { items: NotificationItem[]; unread: number };

const ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  CLIP_NEEDS_REVIEW: CheckSquare,
  MOMENTS_READY: Scissors,
  CLIP_FAILED: AlertTriangle,
  POST_FAILED: AlertTriangle,
  PLAN_NEARLY_USED: CreditCard,
  SECURITY: ShieldCheck,
};

function ago(iso: string) {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}

/** "2026-12-10" as "Dec 10", read as a calendar day rather than a moment in some time zone. */
function shortDate(day: string) {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** The date of the newest changelog entry this browser has opened the bell on, or null. */
function readSeen(): string | null {
  try { return window.localStorage.getItem(CHANGELOG_SEEN_KEY); } catch { return null; }
}

/** The bell in the top bar: what needs the signed-in person, newest first. */
export function NotificationBell() {
  const { token } = useAuth();
  const router = useRouter();
  const [data, setData] = useState<NotificationList | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  // What's new: undefined until read from this browser's storage, so the server render shows no dot.
  const [seen, setSeen] = useState<string | null | undefined>(undefined);
  // The seen date as it was when the bell was last opened, so entries new to this opening keep their "New" label.
  const [newSince, setNewSince] = useState<string | null>(null);

  useEffect(() => { setSeen(readSeen()); }, []);

  function markChangelogSeen() {
    const latest = CHANGELOG[0]?.date;
    if (!latest) return;
    const before = readSeen();
    setNewSince(before);
    try { window.localStorage.setItem(CHANGELOG_SEEN_KEY, latest); } catch { /* Private mode: the dot simply comes back next time. */ }
    setSeen(latest);
  }

  const load = useCallback(async () => {
    if (!token || document.visibilityState !== 'visible') return;
    const res = await apiRequest<NotificationList>('/api/v1/notifications', { token }).catch(() => null);
    if (res?.ok && res.json.data) { setData(res.json.data); setFailed(false); } else setFailed(true);
  }, [token]);

  // Every minute while the tab is visible, and straight away when it becomes visible again.
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!panel.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', escape); };
  }, [open]);

  const markRead = useCallback(async (body: { ids: string[] } | { all: true }) => {
    if (!token) return;
    const ids = 'ids' in body ? new Set(body.ids) : null;
    const now = new Date().toISOString();
    // Read at once on the screen; the list is asked for again if the server did not take it.
    setData((current) => current && {
      unread: ids ? Math.max(0, current.unread - current.items.filter((item) => ids.has(item.id) && !item.readAt).length) : 0,
      items: current.items.map((item) => ((!ids || ids.has(item.id)) && !item.readAt ? { ...item, readAt: now } : item)),
    });
    const res = await apiRequest('/api/v1/notifications/read', { method: 'POST', token, body }).catch(() => null);
    if (!res?.ok) await load();
  }, [token, load]);

  function openItem(item: NotificationItem) {
    setOpen(false);
    if (!item.readAt) void markRead({ ids: [item.id] });
    if (item.link) router.push(item.link);
  }

  const unread = data?.unread ?? 0;
  const updates = seen === undefined ? 0 : unseenEntries(seen).length;
  const latest = CHANGELOG.slice(0, 3);
  const label = ['Notifications', unread ? `${unread} unread` : '', updates ? `${updates} new ${updates === 1 ? 'update' : 'updates'}` : '']
    .filter(Boolean).join(', ');
  return (
    <div ref={panel} className="relative">
      <button type="button" onClick={() => { if (!open) { void load(); markChangelogSeen(); } setOpen((o) => !o); }} aria-expanded={open} aria-haspopup="dialog"
        aria-label={label}
        className="relative inline-flex h-8 w-8 items-center justify-center rounded-full border border-border bg-background text-muted-foreground hover:text-foreground">
        <Bell className="h-4 w-4" aria-hidden="true" />
        {unread > 0 && (
          // Past nine the exact number helps nobody; the list and the spoken label still have it.
          <span aria-hidden="true" className="absolute -right-1 -top-1 min-w-4 rounded-full bg-foreground px-1 text-center text-[11px] font-semibold leading-4 text-background">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
        {unread === 0 && updates > 0 && (
          <span aria-hidden="true" className="absolute right-0 top-0 h-2 w-2 rounded-full bg-primary ring-2 ring-background" />
        )}
      </button>
      {open && (
        <div role="dialog" aria-label="Notifications"
          // On phones the header wraps and the bell can sit at the left, so the panel spans the screen instead.
          className="fixed inset-x-4 top-20 z-40 origin-top-right rounded-lg border border-border glass-panel animate-pop sm:absolute sm:inset-x-auto sm:right-0 sm:top-auto sm:mt-2 sm:w-96">
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
            <h2 className="font-display text-sm font-semibold">Notifications</h2>
            <button type="button" onClick={() => void markRead({ all: true })} disabled={unread === 0}
              className="text-xs text-primary hover:underline disabled:cursor-not-allowed disabled:text-muted-foreground disabled:no-underline">
              Mark all as read
            </button>
          </div>
          <div className="max-h-[60vh] overflow-y-auto">
            {failed && !data && (
              <div role="alert" className="flex items-center justify-between gap-3 px-4 py-6 text-xs">
                <span>Could not load your notifications.</span>
                <button type="button" onClick={() => void load()} className="text-primary hover:underline">Try again</button>
              </div>
            )}
            {!data && !failed && (
              <SkeletonRegion label="Loading notifications" className="space-y-5 px-4 py-4">
                {[0, 1, 2].map((n) => <SkeletonLines key={n} lines={2} />)}
              </SkeletonRegion>
            )}
            {data && data.items.length === 0 && (
              <p className="px-4 py-6 text-xs text-muted-foreground">
                No notifications yet.
              </p>
            )}
            {data && data.items.length > 0 && (
              <ul className="divide-y divide-border">
                {data.items.map((item) => {
                  const Icon = ICONS[item.kind] ?? Bell;
                  return (
                    <li key={item.id}>
                      <button type="button" onClick={() => openItem(item)}
                        className={cn('flex w-full gap-3 px-4 py-3 text-left hover:bg-secondary/50', !item.readAt && 'bg-primary/5')}>
                        <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', item.kind.endsWith('FAILED') ? 'text-destructive' : 'text-primary')} />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span className={cn('text-xs', item.readAt ? 'text-muted-foreground' : 'font-medium text-foreground')}>{item.title}</span>
                            {!item.readAt && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-label="Unread" />}
                          </span>
                          <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{item.body}</span>
                          <span className="mt-1 block text-xs text-muted-foreground">{ago(item.createdAt)}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {latest.length > 0 && (
              <section aria-labelledby="whats-new-heading" className="border-t border-border">
                <h3 id="whats-new-heading" className="px-4 pb-1 pt-3 font-mono text-[11px] uppercase tracking-wider text-muted-foreground">What&apos;s new</h3>
                <ul className="divide-y divide-border">
                  {latest.map((entry) => {
                    const fresh = newSince === null || entry.date > newSince;
                    const inner = (
                      <>
                        <span className="flex items-center gap-2">
                          <span className="text-xs font-medium text-foreground">{entry.title}</span>
                          {fresh && <span className="font-mono text-[11px] uppercase text-primary">New</span>}
                          <time dateTime={entry.date} className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">{shortDate(entry.date)}</time>
                        </span>
                        <span className="mt-0.5 block text-xs text-muted-foreground">{entry.body}</span>
                      </>
                    );
                    return (
                      <li key={`${entry.date}-${entry.title}`}>
                        {entry.href ? (
                          <Link href={entry.href} onClick={() => setOpen(false)} className="block px-4 py-3 hover:bg-secondary/50 focus-visible:bg-secondary/50">
                            {inner}
                          </Link>
                        ) : (
                          <div className="px-4 py-3">{inner}</div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
          </div>
          <div className="border-t border-border px-4 py-2 text-right">
            <Link href="/settings/notifications" className="text-xs text-primary hover:underline" onClick={() => setOpen(false)}>Email settings</Link>
          </div>
        </div>
      )}
    </div>
  );
}
