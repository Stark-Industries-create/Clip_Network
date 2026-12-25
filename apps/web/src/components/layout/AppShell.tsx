'use client';

import React, { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { cn } from '@/lib/utils';
import { usePathname, useRouter } from 'next/navigation';
import { Menu, Plus, X } from 'lucide-react';
import { BrandLoader } from '@/components/brand/BrandMark';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/input';
import { PipelineIndicator } from '@/components/PipelineStatus';
import { NotificationBell } from '@/components/NotificationBell';
import { HeaderQuota } from '@/components/layout/HeaderQuota';
import { AnnouncementBar } from '@/components/layout/AnnouncementBar';
import { UpgradePrompt } from '@/components/UpgradePrompt';
import { DownloadQuality } from '@/components/clips/DownloadQuality';
import { QuickJump } from '@/components/layout/QuickJump';
import { SidebarDrawer, SidebarRail } from '@/components/layout/AppSidebar';
import { useAuth } from '@/components/providers/AuthProvider';
import { needsTerms, TermsStep } from '@/components/auth/TermsStep';
import { showsNewClip } from '@/components/layout/new-clip';

export type BreadcrumbStep = { label: string; href?: string };

/**
 * Tailwind's `xl` breakpoint (80rem). The page's actions sit in the header row from here up and in a row of their
 * own below it on smaller screens, where the sidebar, the quota and long labels would push them past the right edge. They used to be rendered in both places with one hidden by CSS, which mounted every
 * action twice: the Approval queue's Autopilot button loaded the automation settings twice on each visit.
 */
const XL_UP = '(min-width: 80rem)';
function subscribeXlUp(onChange: () => void) {
  const query = window.matchMedia(XL_UP);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}
const xlUpNow = () => window.matchMedia(XL_UP).matches;
// Unknown on the server; the shell only renders once the session has loaded in the browser, so this is not seen.
const xlUpOnServer = (): boolean | null => null;

interface AppShellProps {
  title: string;
  subtitle?: string;
  /**
   * Only for detail pages: linked steps (Create / Recordings) before the title on sm and up, and the title is then
   * the object's own name, set plainly instead of as a poster. Every other page takes its place from the sidebar:
   * the rail's group, and the rail entry when the page sits under one.
   */
  breadcrumb?: BreadcrumbStep[];
  actions?: React.ReactNode;
  requireSuperAdmin?: boolean;
  /**
   * Boards and grids that use every pixel (the library, the calendar, the review stage). Other pages stop at 1280 px
   * of content, so a row's button stays near the words it acts on.
   */
  wide?: boolean;
  children: React.ReactNode;
}

export function AppShell({
  title,
  subtitle,
  breadcrumb,
  actions,
  requireSuperAdmin = false,
  wide = false,
  children,
}: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { booting, user, workspace, workspaceRole, workspaces, switchWorkspace, permissions } = useAuth();
  // One place to start a clip on every page, always the last thing in the header (see new-clip.ts).
  const newClip = !requireSuperAdmin && showsNewClip(pathname ?? '', permissions);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Which of the two action slots is in use, so the actions mount once (see XL_UP).
  const xlUp = useSyncExternalStore<boolean | null>(subscribeXlUp, xlUpNow, xlUpOnServer);
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);
  // The big poster title sits at the top of the page; once it has scrolled under the header, a small copy shows there.
  const [masthead, setMasthead] = useState<HTMLDivElement | null>(null);
  const [titleInHeader, setTitleInHeader] = useState(false);

  useEffect(() => {
    if (!masthead || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setTitleInHeader(!entry.isIntersecting), { rootMargin: '-56px 0px 0px 0px' });
    observer.observe(masthead);
    return () => observer.disconnect();
  }, [masthead]);

  // Friendlier headings while signed in (see `app-calm` in globals.css); the colours match the public pages.
  useEffect(() => {
    document.documentElement.classList.add('app-calm');
    return () => document.documentElement.classList.remove('app-calm');
  }, []);

  // A new page closes the phone drawer.
  useEffect(() => setDrawerOpen(false), [pathname]);

  // Next puts its site-wide default title back when only the query string changes (the clip library writes its
  // search and filters there with router.replace), so the page's own title is restored whenever it is overwritten.
  useEffect(() => {
    const wanted = `${title} · Clip Network`;
    document.title = wanted;
    const observer = new MutationObserver(() => {
      if (document.title !== wanted) document.title = wanted;
    });
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [title]);

  useEffect(() => {
    if (booting) return;
    if (!user || !workspace) {
      router.replace('/login');
      return;
    }
    // A client of an agency has one page: the clips of its campaigns. Every other page's data is refused to it.
    if (workspaceRole === 'CLIENT') {
      router.replace('/client');
      return;
    }
    // A plan picked before sign-up checks out first; everything else waits for the first run.
    if (!user.onboardingCompleted && pathname !== '/onboarding' && pathname !== '/settings/billing') {
      router.replace('/onboarding');
      return;
    }
    if (requireSuperAdmin && user.systemRole !== 'SUPER_ADMIN') {
      router.replace('/dashboard');
    }
  }, [booting, user, workspace, workspaceRole, pathname, requireSuperAdmin, router]);

  if (booting || !user || !workspace || workspaceRole === 'CLIENT') {
    return (
      <div className="min-h-screen bg-background text-foreground flex items-center justify-center">
        <BrandLoader label="Opening your workspace…" />
      </div>
    );
  }

  if (needsTerms(user, pathname ?? '')) return <TermsStep />;

  if (requireSuperAdmin && user.systemRole !== 'SUPER_ADMIN') {
    return null;
  }

  // Detail pages pass linked steps, shown as written; every other page takes its place from the sidebar, so the
  // breadcrumb never names a group the rail does not have.
  const detail = Boolean(breadcrumb);
  // Other pages show no trail: the menu already marks where you are, and the page title names it.
  const crumbs: BreadcrumbStep[] = breadcrumb ?? [];

  return (
    <div className="min-h-screen bg-background text-foreground flex">
      {/* React 19 hoists this into <head>; it outlives Next's site-wide default title on navigation. */}
      <title>{`${title} · Clip Network`}</title>
      <SidebarRail />
      <SidebarDrawer open={drawerOpen} onClose={closeDrawer} />

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 border-b border-border bg-background/85 backdrop-blur-md">
          {/* The header row and the page below share one width, so their left and right edges line up on every screen.
              One row on every screen: menu, title, quota and alerts. On smaller screens the page's own actions sit in a row below. */}
          <div className={cn('mx-auto flex h-14 w-full items-center', wide ? 'max-w-[1760px]' : 'max-w-[1344px]', 'justify-between gap-2 px-4 sm:gap-4 sm:px-8')}>
            <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
              {/* Phones and tablets only: opens the menu drawer. On wide screens the rail is always there and opens
                  its labels on hover or with its own pin button. */}
              <Button
                variant="ghost"
                size="icon"
                className="lg:hidden shrink-0"
                onClick={() => setDrawerOpen((o) => !o)}
                aria-label="Toggle navigation"
                aria-expanded={drawerOpen}
              >
                {drawerOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
              </Button>
              <div className="min-w-0">
                <div className="flex min-w-0 items-center gap-1.5">
                  {crumbs.length > 0 && (
                    <nav aria-label="Breadcrumb" className="hidden min-w-0 items-center gap-1.5 sm:flex lg:shrink-0">
                      {crumbs.map((step, index) => (
                        <React.Fragment key={`${step.label}-${index}`}>
                          {step.href ? (
                            <Link
                              href={step.href}
                              className="block max-w-40 truncate rounded py-0.5 text-sm text-muted-foreground outline-none transition-all duration-150 ease-out motion-reduce:transition-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              {step.label}
                            </Link>
                          ) : (
                            <span className="max-w-40 truncate text-sm text-muted-foreground">{step.label}</span>
                          )}
                          {(index < crumbs.length - 1 || titleInHeader) && <span aria-hidden className="shrink-0 text-sm text-muted-foreground/60">/</span>}
                        </React.Fragment>
                      ))}
                    </nav>
                  )}
                  <div
                    aria-hidden="true"
                    className={`truncate leading-tight transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none font-display text-base font-semibold ${titleInHeader ? 'opacity-100' : 'pointer-events-none translate-y-1 opacity-0'}`}
                  >
                    {title}
                  </div>
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              {workspaces.length > 1 && (
                <NativeSelect
                  aria-label="Workspace"
                  className="hidden h-8 w-auto max-w-40 truncate px-2 text-xs md:block pointer-coarse:min-h-8 pointer-coarse:text-xs"
                  value={workspace.id}
                  onChange={(e) => switchWorkspace(e.target.value)}
                >
                  {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                </NativeSelect>
              )}
              <QuickJump />
              <HeaderQuota />
              <PipelineIndicator />
              <NotificationBell />
              {actions && xlUp === true && (
                <div className="flex items-center gap-2">
                  <span aria-hidden className="mx-1 h-5 w-px bg-border" />
                  {actions}
                </div>
              )}
              {newClip && (
                <Button size="sm" variant="outline" asChild>
                  <Link href="/clips/new" aria-label="New clip"><Plus aria-hidden className="h-3.5 w-3.5" /><span className="hidden sm:inline">New clip</span></Link>
                </Button>
              )}
            </div>
          </div>
          {actions && xlUp === false && <div className="flex flex-wrap items-center gap-2 px-4 pb-2.5 sm:px-8">{actions}</div>}
        </header>

        {workspace?.deletionScheduledAt && (
          <div role="status" className="border-b border-destructive/40 bg-destructive/10 px-4 sm:px-8 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>
              This workspace will be deleted on{' '}
              <strong>{new Date(workspace.deletionScheduledAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}</strong>.
              Nothing new is made or posted until then.
            </span>
            <Link href="/settings/workspace" className="font-medium text-destructive hover:underline">Keep it →</Link>
          </div>
        )}
        {!user.emailVerified && (
          <div className="border-b border-border bg-secondary/50 px-4 sm:px-8 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">
              Your email <strong className="text-foreground">{user.email}</strong> is not verified yet.
            </span>
            <Link href="/verify-email" className="font-medium text-primary hover:underline">
              Verify email →
            </Link>
          </div>
        )}

        {/* A clip is saved with Download, which knows the plan's quality; the browser's own menu on a video does not. */}
        <main onContextMenu={(e) => { if (e.target instanceof HTMLVideoElement) e.preventDefault(); }}
          className={cn('mx-auto w-full flex-1 px-4 py-6 sm:px-8', wide ? 'max-w-[1760px]' : 'max-w-[1344px]')}>
          <AnnouncementBar />
          <div className="mb-6 space-y-1">
            <div ref={setMasthead}>
              {detail ? (
                // A recording, clip or creator: its own name, which can be long, set plainly with no poster mark.
                <h1 className="line-clamp-2 text-balance font-display text-2xl font-semibold leading-tight [overflow-wrap:anywhere]">{title}</h1>
              ) : (
                // Page titles are white: in the app, lime marks the main action and what is live, never a heading.
                <h1 className="line-clamp-2 text-balance font-display text-2xl font-bold leading-tight [overflow-wrap:anywhere]">{title}</h1>
              )}
            </div>
            {subtitle && <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">{subtitle}</p>}
          </div>
          {children}
        </main>
        <DownloadQuality />
        <UpgradePrompt />
      </div>
    </div>
  );
}
