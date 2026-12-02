'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  BarChart3,
  BookOpen,
  CalendarDays,
  ChevronsUpDown,
  Clapperboard,
  Film,
  House,
  LifeBuoy,
  Link2,
  ListChecks,
  LogOut,
  Megaphone,
  Library,
  MonitorPlay,
  Moon,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Radio,
  Settings,
  ShieldAlert,
  Sun,
  UserPlus,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { humanize } from '@/lib/humanize';
import { cn } from '@/lib/utils';

type NavItem = { href: string; label: string; icon: LucideIcon };

// Three clusters in pipeline order: where clips come from and the clips, where they go, how they look.
// Distribution is its own group because sending clips across the internet is the product, not a setting.
// Open, each cluster has a small label; closed, the label becomes a thin divider in the same space,
// so nothing below it moves when the rail opens.
const CLUSTERS: { label: string; items: NavItem[] }[] = [
  {
    label: 'Create',
    items: [
      { href: '/dashboard', label: 'Home', icon: House },
      { href: '/creators', label: 'Creators', icon: Users },
      { href: '/livestreams', label: 'Livestreams', icon: Radio },
      { href: '/sources', label: 'Recordings', icon: MonitorPlay },
      { href: '/clips', label: 'Clips', icon: Film },
    ],
  },
  {
    label: 'Distribute',
    items: [
      { href: '/approvals', label: 'Approval queue', icon: ListChecks },
      { href: '/calendar', label: 'Calendar', icon: CalendarDays },
      { href: '/social-accounts', label: 'Social accounts', icon: Link2 },
      { href: '/campaigns', label: 'Campaigns', icon: Megaphone },
      { href: '/analytics', label: 'Analytics', icon: BarChart3 },
    ],
  },
  {
    label: 'Brand',
    items: [
      { href: '/settings/styles', label: 'Editing styles', icon: Palette },
      { href: '/settings/media', label: 'Media library', icon: Library },
    ],
  },
];

const HELP: NavItem[] = [
  { href: '/settings/workspace', label: 'Settings', icon: Settings },
  { href: '/support', label: 'Support', icon: LifeBuoy },
  { href: '/docs', label: 'Documentation', icon: BookOpen },
];

const INVITE: NavItem = { href: '/settings/team', label: 'Invite teammates', icon: UserPlus };

const ADMIN: NavItem = { href: '/admin', label: 'Admin', icon: ShieldAlert };

const PIN_KEY = 'clipnet.sidebar.pinned';
// Hovering opens the rail only after the pointer rests a moment, so sweeping across it never flickers.
const OPEN_DELAY_MS = 220;
const CLOSE_DELAY_MS = 120;

const MOTION = 'transition-all duration-150 ease-out motion-reduce:transition-none';

export function isNavActive(pathname: string, href: string) {
  if (pathname === href) return true;
  if (href === '/dashboard') return false;
  // "Settings" owns every settings tab except the pages with their own entries.
  if (href === '/settings/workspace') {
    return pathname.startsWith('/settings/') &&
      !pathname.startsWith('/settings/styles') && !pathname.startsWith('/settings/media') &&
      !pathname.startsWith('/settings/team');
  }
  return pathname.startsWith(`${href}/`);
}

type Hint = (target: HTMLElement | null, label?: string) => void;

const itemClass = (active: boolean) =>
  cn(
    'relative flex h-9 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-medium outline-none',
    'focus-visible:ring-2 focus-visible:ring-ring',
    MOTION,
    active
      ? 'bg-accent/10 font-medium text-foreground'
      : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
  );

/** Icon, then a label that fades in when the rail is open. The label stays in the page so it is always read out. */
function ItemInner({ icon: Icon, label, active, expanded }: { icon: LucideIcon; label: string; active: boolean; expanded: boolean }) {
  return (
    <>
      {active && <span aria-hidden className="absolute -left-2 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-accent" />}
      <Icon aria-hidden className={cn('h-4 w-4 shrink-0', active && 'text-foreground dark:text-accent')} />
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

function NavLink({ item, expanded, onNavigate, onHint }: { item: NavItem; expanded: boolean; onNavigate?: () => void; onHint?: Hint }) {
  const pathname = usePathname();
  const active = isNavActive(pathname, item.href);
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
      </Link>
    </li>
  );
}

function ActionButton({
  icon, label, hint, expanded, onClick, onHint,
}: {
  icon: LucideIcon; label: string; hint?: string; expanded: boolean; onClick: () => void; onHint?: Hint;
}) {
  return (
    <li>
      <button type="button" onClick={onClick} className={itemClass(false)} {...hintHandlers(onHint, hint ?? label)}>
        <ItemInner icon={icon} label={label} active={false} expanded={expanded} />
      </button>
    </li>
  );
}

/** Cluster heading: the label when open, a thin divider when closed (the first cluster needs no divider). */
function ClusterLabel({ label, expanded, first }: { label: string; expanded: boolean; first: boolean }) {
  return (
    <li aria-hidden className="relative h-7">
      {!first && (
        <span className={cn('absolute inset-x-1 top-1/2 h-px bg-border', MOTION, expanded ? 'opacity-0' : 'opacity-100')} />
      )}
      <span
        className={cn(
          'absolute inset-x-3 bottom-1 truncate whitespace-nowrap text-[11px] font-medium text-muted-foreground',
          MOTION,
          expanded ? 'opacity-100' : 'opacity-0',
        )}
      >
        {label}
      </span>
    </li>
  );
}

/**
 * Everything inside the sidebar: brand and pin toggle, workspace card, the three clusters, and
 * help, admin and account pinned to the bottom. The desktop rail shows it icon-first; the phone
 * drawer shows it with every label.
 */
function SidebarBody({
  expanded, onNavigate, onHint, pinned, onTogglePin, showIdentity = false,
}: {
  expanded: boolean;
  onNavigate?: () => void;
  onHint?: Hint;
  pinned?: boolean;
  onTogglePin?: () => void;
  showIdentity?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const { user, workspace, workspaceRole, theme, toggleTheme, logout } = useAuth();
  if (!user || !workspace) return null;

  const plan = `${humanize(workspace.planTier)} plan`;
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
          <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Clapperboard className="h-4 w-4" />
          </span>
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

      {/* Workspace card: initial in a lime-tinted circle, name and plan; opens the workspace settings. */}
      <div className="shrink-0 space-y-0.5 px-2 pb-1">
        <Link
          href="/settings/workspace"
          onClick={onNavigate}
          aria-label={`${workspace.name}, ${plan}. Workspace settings`}
          className={cn(
            'flex items-center gap-3 rounded-lg border p-1 outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring',
            MOTION,
            expanded ? 'border-border bg-background/60' : 'border-transparent',
          )}
          {...hintHandlers(onHint, `${workspace.name} · ${plan}`)}
        >
          <span
            aria-hidden
            className={cn(
              'flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent/15 font-display text-sm font-semibold text-foreground ring-1 ring-accent/40',
              workspaceActive && 'ring-2 ring-accent',
            )}
          >
            {workspace.name.trim().charAt(0).toUpperCase() || 'W'}
          </span>
          <span className={cn('flex min-w-0 flex-1 items-center gap-2', MOTION, expanded ? 'opacity-100' : 'opacity-0')}>
            <span className="min-w-0 flex-1 truncate whitespace-nowrap text-[13px] font-medium text-foreground">{workspace.name}</span>
            <span className="shrink-0 whitespace-nowrap rounded-full border border-accent/40 bg-accent/10 px-1.5 py-px text-[10px] font-semibold text-foreground">
              {humanize(workspace.planTier)}
            </span>
            <ChevronsUpDown aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          </span>
        </Link>
        <ul>
          <NavLink item={INVITE} expanded={expanded} onNavigate={onNavigate} onHint={onHint} />
        </ul>
      </div>

      <nav aria-label="Main" className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2 pb-2">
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

      {/* Pinned to the bottom of the rail: help, admin, then the account. */}
      <div className="shrink-0 border-t border-border px-2 py-2">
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
        <ul className="mt-0.5 space-y-0.5">
          <li aria-hidden className="mx-1 my-2 h-px bg-border" />
          {showIdentity && (
            <li className="px-3 pb-1.5">
              <div className="truncate text-xs font-medium">{user.name}</div>
              <div className="truncate text-[11px] text-muted-foreground">{user.email} · {humanize(workspaceRole)}</div>
            </li>
          )}
          <ActionButton
            icon={theme === 'dark' ? Sun : Moon}
            label={theme === 'dark' ? 'Light theme' : 'Dark theme'}
            hint={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            expanded={expanded}
            onClick={toggleTheme}
            onHint={onHint}
          />
          <ActionButton
            icon={LogOut}
            label="Log out"
            hint={`Log out ${user.email}`}
            expanded={expanded}
            onHint={onHint}
            onClick={async () => {
              await logout();
              router.push('/login');
            }}
          />
        </ul>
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
      setPinned(window.localStorage.getItem(PIN_KEY) === '1');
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
      {/* Label hint for the closed rail. Fixed so the scrolling list cannot clip it; hidden from screen readers, which already read each label. */}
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

/** Phones and tablets (below lg): the same navigation with every label, in a drawer from the left. */
export function SidebarDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex lg:hidden">
      <aside aria-label="Sidebar" className="h-full w-[264px] max-w-[85vw] border-r border-border bg-card shadow-xl">
        <SidebarBody expanded onNavigate={onClose} showIdentity />
      </aside>
      <button type="button" className="flex-1 bg-background/70 backdrop-blur-sm" onClick={onClose} aria-label="Close navigation" />
    </div>
  );
}
