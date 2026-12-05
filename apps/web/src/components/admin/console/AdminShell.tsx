'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ArrowLeft, Menu, X } from 'lucide-react';
import { BrandMark } from '@/components/brand/BrandMark';
import { cn } from '@/lib/utils';
import { ADMIN_NAV, adminCode, adminPlace, isAdminActive } from './nav';

export { ADMIN_NAV } from './nav';

function NavList({ pathname, onNavigate }: { pathname: string; onNavigate?: () => void }) {
  return (
    <nav aria-label="Admin" className="space-y-6">
      {ADMIN_NAV.map((section, g) => (
        <div key={section.group}>
          {/* Group headers are the landing page's timecode markers. */}
          <p className="flex items-center gap-2.5 px-3 pb-2 font-mono text-[11px] text-muted-foreground">
            <span className="text-primary">{String(g + 1).padStart(2, '0')}</span>
            <span aria-hidden className="h-px w-4 bg-border" />
            <span>{section.group}</span>
          </p>
          <ul className="space-y-0.5">
            {section.items.map((item, i) => {
              const active = isAdminActive(pathname, item.href);
              const Icon = item.icon;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'group relative flex h-9 items-center gap-2.5 rounded-md px-3 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                      active ? 'bg-secondary font-medium text-foreground' : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground',
                    )}
                  >
                    {/* The current page carries the on-air marker. */}
                    {active && <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-full bg-primary" />}
                    <Icon aria-hidden className={cn('h-4 w-4 shrink-0', active && 'text-primary')} />
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    <span
                      aria-hidden
                      className={cn('font-mono text-[10px] tabular-nums', active ? 'text-foreground/70' : 'text-muted-foreground/50 group-hover:text-muted-foreground')}
                    >
                      {adminCode(g, i)}
                    </span>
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
        <span className="keep-poster block font-poster text-[19px]">Clip Network</span>
        <span className="mt-1 block font-mono text-[11px] text-muted-foreground">Admin console</span>
      </span>
    </Link>
  );
}

/**
 * The landing page's lime ticker, held still: a slim on-air strip naming where you are and the UTC time.
 * It is the one lime band on every console screen.
 */
function OnAirStrip({ pathname }: { pathname: string }) {
  const place = adminPlace(pathname);
  const page = ADMIN_NAV.flatMap((section) => section.items).find((item) => isAdminActive(pathname, item.href));
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const clock = now ? `${String(now.getUTCHours()).padStart(2, '0')}:${String(now.getUTCMinutes()).padStart(2, '0')} UTC` : '';
  return (
    <div className="flex h-8 shrink-0 items-center justify-between gap-4 overflow-hidden bg-[hsl(75_95%_52%)] px-4 text-black sm:px-6 lg:px-8">
      <p className="flex min-w-0 items-center gap-3">
        <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] font-medium">
          <span aria-hidden className="h-2 w-2 rounded-full bg-black motion-safe:animate-pulse" />
          On air
        </span>
        <span aria-hidden className="text-[11px]">✦</span>
        <span className="keep-poster truncate font-poster text-[14px] italic">{place && page ? `${place.group} · ${page.label}` : 'Admin console'}</span>
      </p>
      {clock && (
        <span className="shrink-0 font-mono text-[11px] tabular-nums">
          {place ? <span className="hidden sm:inline">{place.code} · </span> : null}
          {clock}
        </span>
      )}
    </div>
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
 * on-air strip over every page. Pages render their own masthead (AdminPage) inside.
 * `keep-poster` keeps the landing page's Archivo type even after the signed-in app switched headings to its calm face.
 */
export function AdminShell({ userName, children }: { userName: string; children: React.ReactNode }) {
  const pathname = usePathname() ?? '/admin';
  const [open, setOpen] = useState(false);

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className="keep-poster flex min-h-screen bg-background text-foreground">
      <a href="#admin-main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-card focus:px-3 focus:py-2 focus:text-sm">
        Skip to content
      </a>

      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-border bg-card/40 lg:flex">
        <div className="flex h-[72px] items-center border-b border-border px-4"><Brand /></div>
        <div className="flex-1 overflow-y-auto px-2 py-5"><NavList pathname={pathname} /></div>
        <div className="space-y-1 border-t border-border px-2 py-3">
          <p className="truncate px-3 font-mono text-[11px] text-muted-foreground">Signed in as {userName}</p>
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
              <NavList pathname={pathname} onNavigate={() => setOpen(false)} />
              <div className="mt-5 border-t border-border pt-3"><BackLink onNavigate={() => setOpen(false)} /></div>
            </div>
          </div>
        )}

        <OnAirStrip pathname={pathname} />
        <main id="admin-main" className="min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}

/** Full-screen notice inside the console frame's look, for states before the shell can render. */
export function AdminScreen({ children }: { children: React.ReactNode }) {
  return <div className="keep-poster grid min-h-screen place-items-center bg-background px-4 text-foreground"><div className="w-full max-w-lg">{children}</div></div>;
}
