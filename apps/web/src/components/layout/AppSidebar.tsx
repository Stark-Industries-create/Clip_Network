'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  BarChart3,
  BookOpen,
  ChevronsUpDown,
  Film,
  House,
  LifeBuoy,
  LogOut,
  SquareCheck,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Send,
  Settings,
  ShieldAlert,
  Sun,
  UserPlus,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { BrandMark } from '@/components/brand/BrandMark';
import { useAuth } from '@/components/providers/AuthProvider';
import { humanize } from '@/lib/humanize';
import { apiRequest, type ClipSummary } from '@/lib/saas-types';
import { cn } from '@/lib/utils';
import { siteHref } from '@/lib/hosts';

type NavItem = { href: string; label: string; icon: LucideIcon; count?: 'review' };

// Two clusters in pipeline order: making clips (sources, clips and their look), then sending them out.
// Distribution is its own group because sending clips across the internet is the product, not a setting.
// Everything used rarely (team, media library, theme, docs, log out) lives in Settings or the account
// menu behind the workspace card, so the rail fits a laptop screen without scrolling.
// Open, each cluster has a small label; closed, the label becomes a thin divider in the same space,
// so nothing below it moves when the rail opens.
const CLUSTERS: { label: string; items: NavItem[] }[] = [
  {
    label: 'Create',
    items: [
      { href: '/dashboard', label: 'Home', icon: House },
      { href: '/approvals', label: 'Review', icon: SquareCheck, count: 'review' },
      { href: '/clips', label: 'Clips', icon: Film },
      { href: '/creators', label: 'Creators', icon: Users },
    ],
  },
  {
    label: 'Distribute',
    items: [
      { href: '/calendar', label: 'Publish', icon: Send },
      { href: '/analytics', label: 'Analytics', icon: BarChart3 },
    ],
  },
];

/**
 * Pages folded into one rail entry, so six entries cover the app (Hick's law): recordings and replays live with
 * Clips (Home shows the recordings with moments to pick), and accounts, campaigns and the post log with Publish.
 * Review has its own entry with the number waiting: it is the work people come back for.
 */
const ALSO_UNDER: Record<string, string[]> = {
  '/clips': ['/sources', '/replays'],
  '/calendar': ['/publishing', '/social-accounts', '/campaigns'],
};

const HELP: NavItem[] = [
  { href: '/settings/workspace', label: 'Settings', icon: Settings },
  { href: '/support', label: 'Help', icon: LifeBuoy },
];

const ADMIN: NavItem = { href: '/admin', label: 'Admin', icon: ShieldAlert };

const PIN_KEY = 'clipnet.sidebar.pinned';
/** The header's menu button (wide screens) sends this to open or close the labelled sidebar, as in YouTube Studio. */
export const SIDEBAR_TOGGLE_EVENT = 'clipnet:sidebar-toggle';

/** Opens or closes the labelled sidebar on wide screens (the rail listens for it). */
export function toggleSidebar() {
  window.dispatchEvent(new Event(SIDEBAR_TOGGLE_EVENT));
}
// Hovering opens the rail only after the pointer rests a moment, so sweeping across it never flickers.
const OPEN_DELAY_MS = 220;
const CLOSE_DELAY_MS = 120;

const MOTION = 'transition-all duration-150 ease-out motion-reduce:transition-none';

export function isNavActive(pathname: string, href: string) {
  const under = (base: string) => pathname === base || pathname.startsWith(`${base}/`);
  if (pathname === href) return true;
  if (href === '/dashboard') return false;
  // "Settings" owns every settings page, Editing styles included.
  if (href === '/settings/workspace') return pathname.startsWith('/settings/');
  return under(href) || (ALSO_UNDER[href] ?? []).some(under);
}

type Hint = (target: HTMLElement | null, label?: string) => void;

// Short screens (under 760px tall) get slightly smaller rows so the whole rail still fits.
const itemClass = (active: boolean) =>
  cn(
    'relative flex h-9 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-medium outline-none [@media(max-height:760px)]:h-8',
    'focus-visible:ring-2 focus-visible:ring-ring',
    MOTION,
    active
      ? 'bg-secondary font-semibold text-foreground'
      : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
  );

/** Icon, then a label that fades in when the rail is open. The label stays in the page so it is always read out. */
function ItemInner({ icon: Icon, label, active, expanded }: { icon: LucideIcon; label: string; active: boolean; expanded: boolean }) {
  return (
    <>
      <Icon aria-hidden className={cn('h-4 w-4 shrink-0', active && 'text-foreground')} />
      <span className={cn('truncate whitespace-nowrap', MOTION, expanded ? 'opacity-100' : 'opacity-0')}>{label}</span>
    </>
  );
}

function hintHandlers(onHint: Hint | undefined, label: string) {
  if (!onHint) return {};
  return {
    onMouseEnter: (event: React.MouseEvent<HTMLElement>) => onHint(event.currentTarget, label),
    onMouseLeave: () => onHint(null),
    onFocus: (event: React.FocusEvent<HTMLElement>) => onHint(event.currentTarget, label),
    onBlur: () => onHint(null),
  };
}

/** How many clips wait for a decision, for the Review entry. Read with the shared 10 s cache, again every minute. */
function useWaitingCount(enabled: boolean) {
  const { token } = useAuth();
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled || !token) return;
    let live = true;
    const read = () => apiRequest<ClipSummary>('/api/v1/clips/summary', { token, cache: true })
      .then((res) => { if (live && res.ok && res.json.data) setCount(res.json.data.awaitingReview ?? 0); })
      .catch(() => undefined);
    void read();
    const timer = window.setInterval(read, 60_000);
    return () => { live = false; window.clearInterval(timer); };
  }, [enabled, token]);
  return count;
}

function NavLink({ item, expanded, onNavigate, onHint }: { item: NavItem; expanded: boolean; onNavigate?: () => void; onHint?: Hint }) {
  const pathname = usePathname();
  const active = isNavActive(pathname, item.href);
  const waiting = useWaitingCount(item.count === 'review');
  return (
    <li>
      <Link
        href={item.href}
        onClick={onNavigate}
        aria-current={active ? 'page' : undefined}
        className={itemClass(active)}
        {...hintHandlers(onHint, item.label)}
      >
        <ItemInner icon={item.icon} label={item.label} active={active} expanded={expanded} />
        {waiting !== null && waiting > 0 && (
          <span className={cn('ml-auto text-xs tabular-nums text-muted-foreground', MOTION, expanded ? 'opacity-100' : 'opacity-0')}>
            {waiting.toLocaleString('en-US')}<span className="sr-only"> waiting</span>
          </span>
        )}
      </Link>
    </li>
  );
}

/** Cluster heading: the label when open, a thin divider when closed (the first cluster needs no divider). */
function ClusterLabel({ label, expanded, first }: { label: string; expanded: boolean; first: boolean }) {
  return (
    <li aria-hidden className="relative h-7 [@media(max-height:760px)]:h-6">
      {!first && (
        <span className={cn('absolute inset-x-1 top-1/2 h-px bg-border', MOTION, expanded ? 'opacity-0' : 'opacity-100')} />
      )}
      <span
        className={cn(
          'absolute inset-x-3 bottom-1 truncate whitespace-nowrap text-xs font-medium text-muted-foreground',
          MOTION,
          expanded ? 'opacity-100' : 'opacity-0',
        )}
      >
        {label}
      </span>
    </li>
  );
}

const menuRow =
  'flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm font-medium text-muted-foreground outline-none ' +
  'hover:bg-secondary hover:text-foreground focus-visible:bg-secondary focus-visible:text-foreground ' + MOTION;

/**
 * The workspace card and its menu: who is signed in, workspace settings, inviting teammates, theme,
 * documentation and log out. The menu is fixed to the screen so the narrow rail never clips it.
 */
function AccountMenu({ expanded, onNavigate, onHint, active }: { expanded: boolean; onNavigate?: () => void; onHint?: Hint; active: boolean }) {
  const router = useRouter();
  const { user, workspace, workspaceRole, theme, toggleTheme, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = React.useId();

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', escape);
    menu.current?.querySelector<HTMLElement>('a, button')?.focus();
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  if (!user || !workspace) return null;
  const plan = `${humanize(workspace.planTier)} plan`;

  function toggle() {
    const box = trigger.current?.getBoundingClientRect();
    // Drops under the card, over the nav. Fixed, so the rail's clipping does not cut it off, and it
    // stays put when hovering opens the rail.
    if (box) setPlace({ top: box.bottom + 6, left: box.left });
    setOpen((current) => !current);
    onHint?.(null);
  }
  const go = () => {
    setOpen(false);
    onNavigate?.();
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? menuId : undefined}
        aria-label={`${workspace.name}, ${plan}. Account menu`}
        className={cn(
          'flex w-full items-center gap-3 rounded-lg border p-1 text-left outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring',
          MOTION,
          expanded ? 'border-border bg-background/60' : 'border-transparent',
        )}
        {...(open ? {} : hintHandlers(onHint, `${workspace.name} · ${plan}`))}
      >
        <span
          aria-hidden
          className={cn(
            'flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent/15 font-display text-sm font-semibold text-foreground ring-1 ring-accent/40',
            active && 'ring-2 ring-accent',
          )}
        >
          {workspace.name.trim().charAt(0).toUpperCase() || 'W'}
        </span>
        <span className={cn('flex min-w-0 flex-1 items-center gap-2', MOTION, expanded ? 'opacity-100' : 'opacity-0')}>
          <span className="min-w-0 flex-1 truncate whitespace-nowrap text-[13px] font-medium text-foreground">{workspace.name}</span>
          <span className="shrink-0 whitespace-nowrap rounded-full border border-accent/40 bg-accent/10 px-1.5 py-px text-[11px] font-semibold text-foreground">
            {humanize(workspace.planTier)}
          </span>
          <ChevronsUpDown aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        </span>
      </button>
      {open && place && (
        <div
          ref={menu}
          id={menuId}
          role="dialog"
          aria-label="Account"
          style={{ top: place.top, left: place.left }}
          className="fixed z-[60] w-64 max-w-[calc(100vw-1rem)] rounded-xl border border-border bg-card p-1.5 text-card-foreground shadow-xl"
        >
          <div className="px-2.5 pb-2 pt-1.5">
            <div className="truncate text-sm font-semibold">{user.name}</div>
            <div className="truncate text-xs text-muted-foreground">{user.email}</div>
            <div className="mt-1 truncate text-xs text-muted-foreground">
              {workspace.name} · {humanize(workspaceRole)} · {plan}
            </div>
          </div>
          <div aria-hidden className="my-1 h-px bg-border" />
          <Link href="/settings/workspace" onClick={go} className={menuRow}>
            <Settings aria-hidden className="h-4 w-4" /> Workspace settings
          </Link>
          <Link href="/settings/team" onClick={go} className={menuRow}>
            <UserPlus aria-hidden className="h-4 w-4" /> Invite teammates
          </Link>
          <Link href={siteHref('/docs')} onClick={go} className={menuRow}>
            <BookOpen aria-hidden className="h-4 w-4" /> Documentation
          </Link>
          <button type="button" onClick={toggleTheme} className={menuRow}>
            {theme === 'dark' ? <Sun aria-hidden className="h-4 w-4" /> : <Moon aria-hidden className="h-4 w-4" />}
            {theme === 'dark' ? 'Light theme' : 'Dark theme'}
          </button>
          <div aria-hidden className="my-1 h-px bg-border" />
          <button
            type="button"
            className={menuRow}
            onClick={async () => {
              setOpen(false);
              await logout();
              router.push('/login');
            }}
          >
            <LogOut aria-hidden className="h-4 w-4" /> Log out
          </button>
        </div>
      )}
    </>
  );
}

/**
 * Everything inside the sidebar: brand and pin toggle, the workspace card with the account menu,
 * the two clusters, and settings and help pinned to the bottom. The desktop rail shows it
 * icon-first; the phone drawer shows it with every label.
 */
function SidebarBody({
  expanded, onNavigate, onHint, pinned, onTogglePin,
}: {
  expanded: boolean;
  onNavigate?: () => void;
  onHint?: Hint;
  pinned?: boolean;
  onTogglePin?: () => void;
}) {
  const pathname = usePathname();
  const { user, workspace } = useAuth();
  if (!user || !workspace) return null;

  const workspaceActive = isNavActive(pathname, '/settings/workspace');

  return (
    <div className="flex h-full flex-col">
      {/* Brand mark, with the pin toggle at the top right once the rail is open. */}
      <div className="relative flex h-12 shrink-0 items-center px-2">
        <Link
          href="/dashboard"
          onClick={onNavigate}
          aria-label="Clip Network home"
          className={cn('flex items-center gap-3 rounded-lg p-1 outline-none focus-visible:ring-2 focus-visible:ring-ring', MOTION)}
        >
          <BrandMark size={32} className="rounded-lg" />
          <span className={cn('whitespace-nowrap font-display text-sm font-semibold tracking-tight', MOTION, expanded ? 'opacity-100' : 'opacity-0')}>
            Clip Network
          </span>
        </Link>
        {onTogglePin && (
          // Closed, the button is invisible and ignores the pointer, but a keyboard user can still tab to it.
          <button
            type="button"
            onClick={onTogglePin}
            aria-pressed={pinned}
            aria-label={pinned ? 'Collapse sidebar' : 'Keep sidebar open'}
            title={pinned ? 'Collapse sidebar' : 'Keep sidebar open'}
            className={cn(
              'absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md bg-card text-muted-foreground outline-none',
              'hover:bg-secondary hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring',
              MOTION,
              expanded ? 'opacity-100' : 'pointer-events-none opacity-0',
            )}
          >
            {pinned ? <PanelLeftClose className="h-4 w-4" aria-hidden /> : <PanelLeftOpen className="h-4 w-4" aria-hidden />}
          </button>
        )}
      </div>

      {/* Workspace card: opens the account menu. */}
      <div className="shrink-0 px-2 pb-1">
        <AccountMenu expanded={expanded} onNavigate={onNavigate} onHint={onHint} active={workspaceActive} />
      </div>

      {/* Sized to fit without scrolling; on the desktop rail overflow stays clipped so it never shows a scrollbar. The phone drawer can still scroll in landscape. */}
      <nav aria-label="Main" className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2 pb-2 lg:overflow-hidden">
        <ul className="space-y-0.5">
          {CLUSTERS.map((cluster, index) => (
            <React.Fragment key={cluster.label}>
              <ClusterLabel label={cluster.label} expanded={expanded} first={index === 0} />
              {cluster.items.map((item) => (
                <NavLink key={item.href} item={item} expanded={expanded} onNavigate={onNavigate} onHint={onHint} />
              ))}
            </React.Fragment>
          ))}
        </ul>
      </nav>

      {/* Pinned to the bottom of the rail: settings, help and, for staff, admin. */}
      <div className="shrink-0 border-t border-border px-2 py-2 [@media(max-height:760px)]:py-1.5">
        <nav aria-label="Help">
          <ul className="space-y-0.5">
            {HELP.map((item) => (
              <NavLink key={item.href} item={item} expanded={expanded} onNavigate={onNavigate} onHint={onHint} />
            ))}
            {user.systemRole === 'SUPER_ADMIN' && (
              <NavLink item={ADMIN} expanded={expanded} onNavigate={onNavigate} onHint={onHint} />
            )}
          </ul>
        </nav>
      </div>
    </div>
  );
}

/**
 * Desktop (lg and up): a 56px icon rail. Resting the pointer on it opens it over the page; the pin
 * button keeps it open and only then pushes the page aside, so content never jumps on hover.
 */
export function SidebarRail() {
  const pathname = usePathname();
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  // No width animation until the saved pin state is read, so a pinned rail does not slide open on load.
  const [ready, setReady] = useState(false);
  const [hint, setHint] = useState<{ label: string; top: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    try {
      // Open with labels by default on wide screens, where the labelled list fits beside the page; a choice the
      // person made (pin or unpin) wins. Thirteen bare icons were hard to tell apart for anyone new.
      const saved = window.localStorage.getItem(PIN_KEY);
      setPinned(saved === null ? window.matchMedia('(min-width: 1280px)').matches : saved === '1');
    } catch {
      /* storage blocked: start collapsed */
    }
    const frame = requestAnimationFrame(() => setReady(true));
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer.current);
    };
  }, []);

  useEffect(() => setHint(null), [pathname]);

  const togglePin = useCallback(() => {
    setPinned((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(PIN_KEY, next ? '1' : '0');
      } catch {
        /* storage blocked: the choice lasts until reload */
      }
      return next;
    });
    setHovered(false);
    setHint(null);
  }, []);

  useEffect(() => {
    window.addEventListener(SIDEBAR_TOGGLE_EVENT, togglePin);
    return () => window.removeEventListener(SIDEBAR_TOGGLE_EVENT, togglePin);
  }, [togglePin]);

  const onHint = useCallback<Hint>((target, label) => {
    if (!target || !label) return setHint(null);
    const box = target.getBoundingClientRect();
    setHint({ label, top: box.top + box.height / 2 });
  }, []);

  const expanded = pinned || hovered;

  return (
    <>
      {/* Holds the page's space: the collapsed width, or the full width only while pinned. */}
      <div aria-hidden className={cn('hidden shrink-0 lg:block', ready && MOTION, pinned ? 'w-[232px]' : 'w-14')} />
      <aside
        aria-label="Sidebar"
        onMouseEnter={() => {
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setHovered(true), OPEN_DELAY_MS);
        }}
        onMouseLeave={() => {
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setHovered(false), CLOSE_DELAY_MS);
          setHint(null);
        }}
        className={cn(
          'fixed inset-y-0 left-0 z-40 hidden overflow-hidden border-r border-border bg-card lg:block',
          ready && MOTION,
          expanded ? 'w-[232px]' : 'w-14',
          hovered && !pinned && 'shadow-xl',
        )}
      >
        <SidebarBody expanded={expanded} onHint={onHint} pinned={pinned} onTogglePin={togglePin} />
      </aside>
      {/* Label hint for the closed rail. Fixed so the rail's clipping cannot hide it; hidden from screen readers, which already read each label. */}
      {hint && !expanded && (
        <div
          aria-hidden
          style={{ top: hint.top }}
          className="pointer-events-none fixed left-16 z-50 hidden -translate-y-1/2 whitespace-nowrap rounded-md border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-card-foreground shadow-lg lg:block"
        >
          {hint.label}
        </div>
      )}
    </>
  );
}

/**
 * Phones and tablets (below lg): the same navigation with every label, in a drawer from the left. It behaves as
 * a modal dialog: focus moves into it, Tab stays inside, Escape or the backdrop closes it, and focus goes back to
 * the button that opened it.
 */
export function SidebarDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const panel = useRef<HTMLElement>(null);
  // Read through a ref, so a new onClose from a parent render does not re-run the effect and move focus again.
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusable = () => Array.from(panel.current?.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ) ?? []).filter((element) => element.offsetParent !== null);
    focusable()[0]?.focus();
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { close.current(); return; }
      if (event.key !== 'Tab') return;
      const items = focusable();
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', keys);
    return () => {
      document.removeEventListener('keydown', keys);
      opener?.focus();
    };
  }, [open]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex lg:hidden">
      <aside ref={panel} role="dialog" aria-modal="true" aria-label="Navigation" className="h-full w-[264px] max-w-[85vw] border-r border-border bg-card shadow-xl">
        <SidebarBody expanded onNavigate={onClose} />
      </aside>
      <button type="button" tabIndex={-1} className="flex-1 bg-background/70 backdrop-blur-sm" onClick={onClose} aria-label="Close navigation" />
    </div>
  );
}
