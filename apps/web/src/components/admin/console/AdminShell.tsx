'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { AlertTriangle, ArrowLeft, Menu, X } from 'lucide-react';
import { BrandMark } from '@/components/brand/BrandMark';
import { cn } from '@/lib/utils';
import { ADMIN_NAV, isAdminActive } from './nav';
import { useAdminData } from './kit';
import { formatDuration, formatNumber } from './format';

export { ADMIN_NAV } from './nav';

// -----------------------------------------------------------------------------------------------------------------
// Trouble signals

type Tone = 'danger' | 'warning';
type Trouble = { text: string; href: string; tone: Tone };
type NavCount = { count: number; tone: Tone };

/** The parts of GET /api/v1/admin/console/health the frame reads (the System health page reads the whole). */
interface HealthSignals {
  database: { ok: boolean };
  workers: { online: number };
  online?: { people: number };
  clipMakingPaused?: boolean;
  queue: { oldestWaitSec: number; waiting: Record<string, { count: number }> };
}
/** The counts of GET /api/v1/admin/jobs?state=FAILED&days=7: what failed in the last week and still is. */
interface FailedJobs { counts: { FAILED: number } }

/** The same wait the System health page and the overview call long. */
const LONG_WAIT_SEC = 15 * 60;
/** How often the frame looks again. Both reads are ones the health and processing pages already make. */
const SIGNAL_REFRESH_MS = 30_000;

/**
 * What is wrong right now, from two reads the console already serves. The line and the rail stay quiet
 * when this is empty, so colour in the frame always means something needs a person.
 */
function useConsoleSignals() {
  const health = useAdminData<HealthSignals>('/api/v1/admin/console/health', { refreshMs: SIGNAL_REFRESH_MS });
  const jobs = useAdminData<FailedJobs>('/api/v1/admin/jobs?state=FAILED&days=7', { refreshMs: SIGNAL_REFRESH_MS });
  const troubles: Trouble[] = [];
  const navCounts: Record<string, NavCount> = {};
  const h = health.data;
  if (h) {
    if (!h.database.ok) troubles.push({ text: 'The database is not answering', href: '/admin/health', tone: 'danger' });
    if (h.workers.online === 0) troubles.push({ text: 'No workers are online', href: '/admin/health', tone: 'danger' });
    if (h.clipMakingPaused) troubles.push({ text: 'Clip making is paused', href: '/admin/health', tone: 'warning' });
    const waiting = Object.values(h.queue.waiting).reduce((sum, kind) => sum + kind.count, 0);
    if (waiting > 0 && h.queue.oldestWaitSec >= LONG_WAIT_SEC) {
      troubles.push({ text: `Work has waited ${formatDuration(h.queue.oldestWaitSec)}`, href: '/admin/health', tone: 'warning' });
    }
  }
  const failed = jobs.data?.counts.FAILED ?? 0;
  if (failed > 0) {
    troubles.push({ text: `${formatNumber(failed)} ${failed === 1 ? 'job' : 'jobs'} failed`, href: '/admin/operations?state=FAILED&days=7', tone: 'warning' });
    navCounts['/admin/operations'] = { count: failed, tone: 'warning' };
  }
  return { troubles, navCounts, online: h?.online?.people ?? null };
}

function NavList({ pathname, onNavigate, counts = {} }: { pathname: string; onNavigate?: () => void; counts?: Record<string, NavCount> }) {
  return (
    <nav aria-label="Admin" className="space-y-4">
      {ADMIN_NAV.map((section) => (
        <div key={section.group}>
          <p className="px-3 pb-1.5 text-xs font-medium text-muted-foreground">{section.group}</p>
          <ul className="space-y-0.5">
            {section.items.map((item) => {
              const active = isAdminActive(pathname, item.href);
              const Icon = item.icon;
              const waiting = counts[item.href];
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'group relative flex h-8 items-center gap-2.5 rounded-md px-3 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11',
                      active ? 'bg-secondary font-medium text-foreground' : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground',
                    )}
                  >
                    {/* The current page carries a plain marker; lime is kept for the primary action and for trouble. */}
                    {active && <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-sm bg-foreground" />}
                    <Icon aria-hidden className={cn('h-4 w-4 shrink-0', active && 'text-foreground')} />
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {/* A count shows only where work needs a person. */}
                    {waiting && (
                      <span className={cn('text-xs font-medium tabular-nums', waiting.tone === 'danger' ? 'text-destructive' : 'text-warning')}>
                        {formatNumber(waiting.count)}
                        <span className="sr-only"> need a look</span>
                      </span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function Brand() {
  return (
    <Link href="/admin" className="flex items-center gap-2.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <BrandMark size={32} />
      <span className="leading-none">
        <span className="block font-display text-[15px] font-semibold">Clip Network</span>
        <span className="mt-1 block text-xs text-muted-foreground">Admin</span>
      </span>
    </Link>
  );
}

/** Pages that already open with what is wrong, so the strip would only repeat it. */
const SAYS_IT_ITSELF = ['/admin', '/admin/health', '/admin/operations'];

/** One line over the page while something needs a person. Nothing at all on a normal day. */
function TroubleStrip({ pathname, troubles }: { pathname: string; troubles: Trouble[] }) {
  const shown = troubles.length > 0 && !SAYS_IT_ITSELF.includes(pathname);
  const danger = troubles.some((t) => t.tone === 'danger');
  return (
    <div role="status">
      {shown && (
        <ul className={cn('flex min-h-9 flex-wrap items-center gap-x-4 gap-y-0.5 border-b px-4 py-1.5 text-[13px] sm:px-6 lg:px-8',
          danger ? 'border-destructive/30 bg-destructive/10 text-destructive' : 'border-warning/30 bg-warning/10 text-warning')}>
          {troubles.map((t) => (
            <li key={t.text} className="flex items-center gap-1.5">
              <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0" />
              <Link href={t.href} className="font-medium underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
                {t.text}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** How many signed-in people have the app open, on every page. Nothing until the first answer. */
function OnlineLine({ people, onNavigate }: { people: number | null; onNavigate?: () => void }) {
  if (people === null) return null;
  return (
    <Link
      href="/admin/users?status=ONLINE"
      onClick={onNavigate}
      className="flex h-8 items-center gap-2 rounded-md px-3 text-sm text-muted-foreground outline-none hover:bg-secondary/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span aria-hidden className="grid h-4 w-4 place-items-center"><span className={cn('h-2 w-2 rounded-full', people ? 'bg-success' : 'bg-muted-foreground')} /></span>
      <span className="tabular-nums">{formatNumber(people)} online now</span>
    </Link>
  );
}

function BackLink({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <Link
      href="/dashboard"
      onClick={onNavigate}
      className="flex h-8 items-center gap-2 rounded-md px-3 text-sm text-muted-foreground outline-none hover:bg-secondary/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ArrowLeft aria-hidden className="h-4 w-4" />
      Back to workspace
    </Link>
  );
}

/**
 * The admin console frame: a grouped navigation rail on desktop, a top bar with a drawer on phones, and the
 * trouble line when something needs a person. Pages render their own title (AdminPage) inside.
 */
export function AdminShell({ userName, children }: { userName: string; children: React.ReactNode }) {
  const pathname = usePathname() ?? '/admin';
  const [open, setOpen] = useState(false);
  const { troubles, navCounts, online } = useConsoleSignals();

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      <a href="#admin-main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-card focus:px-3 focus:py-2 focus:text-sm">
        Skip to content
      </a>

      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-border bg-card/40 lg:flex">
        <div className="flex h-14 items-center border-b border-border px-4"><Brand /></div>
        <div className="flex-1 overflow-y-auto px-2 py-5"><NavList pathname={pathname} counts={navCounts} /></div>
        <div className="space-y-1 border-t border-border px-2 py-3">
          <OnlineLine people={online} />
          <p className="truncate px-3 text-xs text-muted-foreground">Signed in as {userName}</p>
          <BackLink />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-border bg-background/90 px-4 backdrop-blur-md lg:hidden">
          <Brand />
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            aria-label={open ? 'Close admin menu' : 'Open admin menu'}
            aria-expanded={open}
            aria-controls="admin-drawer-nav"
            className="grid h-9 w-9 place-items-center rounded-md border border-border outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {open ? <X aria-hidden className="h-4 w-4" /> : <Menu aria-hidden className="h-4 w-4" />}
          </button>
        </header>

        {open && (
          <div className="fixed inset-0 top-14 z-30 lg:hidden">
            <button type="button" aria-label="Close admin menu" className="absolute inset-0 bg-black/50" onClick={() => setOpen(false)} />
            <div id="admin-drawer-nav" className="relative h-full w-72 max-w-[85vw] overflow-y-auto border-r border-border bg-background px-2 py-4">
              <NavList pathname={pathname} counts={navCounts} onNavigate={() => setOpen(false)} />
              <div className="mt-5 space-y-1 border-t border-border pt-3"><OnlineLine people={online} onNavigate={() => setOpen(false)} /><BackLink onNavigate={() => setOpen(false)} /></div>
            </div>
          </div>
        )}

        <TroubleStrip pathname={pathname} troubles={troubles} />
        <main id="admin-main" className="min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}

/** Full-screen notice inside the console frame's look, for states before the shell can render. */
export function AdminScreen({ children }: { children: React.ReactNode }) {
  return <div className="grid min-h-screen place-items-center bg-background px-4 text-foreground"><div className="w-full max-w-lg">{children}</div></div>;
}
