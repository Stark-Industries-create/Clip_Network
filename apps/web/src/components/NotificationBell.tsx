'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, Bell, CheckSquare, CreditCard, Loader2, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { cn } from '@/lib/utils';

type NotificationItem = {
  id: string; kind: string; title: string; body: string; link: string | null; readAt: string | null; createdAt: string;
};
type NotificationList = { items: NotificationItem[]; unread: number };

const ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  CLIP_NEEDS_REVIEW: CheckSquare,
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

/** The bell in the top bar: what needs the signed-in person, newest first. */
export function NotificationBell() {
  const { token } = useAuth();
  const router = useRouter();
  const [data, setData] = useState<NotificationList | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);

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
    const res = await apiRequest<{ marked: number }>('/api/v1/notifications/read', { method: 'POST', token, body }).catch(() => null);
    if (!res?.ok) return;
    const ids = 'ids' in body ? new Set(body.ids) : null;
    const now = new Date().toISOString();
    setData((current) => current && {
      unread: ids ? Math.max(0, current.unread - (res.json.data?.marked ?? 0)) : 0,
      items: current.items.map((item) => ((!ids || ids.has(item.id)) && !item.readAt ? { ...item, readAt: now } : item)),
    });
  }, [token]);

  function openItem(item: NotificationItem) {
    setOpen(false);
    if (!item.readAt) void markRead({ ids: [item.id] });
    if (item.link) router.push(item.link);
  }

  async function markAll() {
    if (busy) return;
    setBusy(true);
    await markRead({ all: true });
    setBusy(false);
  }

  const unread = data?.unread ?? 0;
  return (
    <div ref={panel} className="relative">
      <button type="button" onClick={() => { if (!open) void load(); setOpen((o) => !o); }} aria-expanded={open} aria-haspopup="dialog"
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        className="relative inline-flex h-8 w-8 items-center justify-center rounded-full border border-border bg-background text-muted-foreground hover:text-foreground">
        <Bell className="h-4 w-4" aria-hidden="true" />
        {unread > 0 && (
          <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-primary px-1 text-center text-[10px] font-semibold leading-4 text-primary-foreground">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      {open && (
        <div role="dialog" aria-label="Notifications"
          // On phones the header wraps and the bell can sit at the left, so the panel spans the screen instead.
          className="fixed inset-x-4 top-20 z-40 rounded-lg border border-border bg-card shadow-lg sm:absolute sm:inset-x-auto sm:right-0 sm:top-auto sm:mt-2 sm:w-96">
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
            <h2 className="font-display text-sm font-semibold">Notifications</h2>
            <button type="button" onClick={() => void markAll()} disabled={busy || unread === 0}
              className="text-xs text-primary hover:underline disabled:cursor-not-allowed disabled:text-muted-foreground disabled:no-underline">
              {busy ? 'Marking…' : 'Mark all as read'}
            </button>
          </div>
          <div className="max-h-[60vh] overflow-y-auto">
            {failed && !data && (
              <div role="alert" className="flex items-center justify-between gap-3 px-4 py-6 text-xs">
                <span>Could not load your notifications.</span>
                <button type="button" onClick={() => void load()} className="text-primary hover:underline">Retry</button>
              </div>
            )}
            {!data && !failed && (
              <p role="status" className="flex items-center gap-2 px-4 py-6 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> Loading…
              </p>
            )}
            {data && data.items.length === 0 && (
              <p className="px-4 py-6 text-xs text-muted-foreground">
                Nothing yet. Clips waiting for approval, failed clips and posts, and plan limits show up here.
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
                          <span className="mt-0.5 line-clamp-2 block text-[11px] text-muted-foreground">{item.body}</span>
                          <span className="mt-1 block text-[11px] text-muted-foreground">{ago(item.createdAt)}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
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
