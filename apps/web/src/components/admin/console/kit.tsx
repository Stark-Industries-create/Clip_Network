'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { ChevronLeft, ChevronRight, Lock, RefreshCw, Search, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { cn } from '@/lib/utils';
import { PosterTitle, Timecode } from '@/components/brand/Poster';
import { PageStack, Panel as SectionPanel, Section, SectionTitle, StatStrip, type Stat } from '@/components/ui/section';
import { adminPlace } from './nav';
import { EMPTY_VALUE, formatNumber, timeAgo } from './format';
import { Alert, LoadError } from '@/components/ui/alert';
import { NativeSelect } from '@/components/ui/input';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

// The page structure every signed-in page uses (docs/FRONTEND_REFERENCE.md section 13), re-exported so admin pages
// import their building blocks from one place.
export { PageStack, Section, StatStrip };
export type { Stat };

/*
 * Building blocks every admin console page uses, so loading, empty, error and permission states look and read
 * the same everywhere. Broadcast control room: ruled panels, mono figures, lime only for the primary action and
 * the live marker.
 */

// -----------------------------------------------------------------------------------------------------------------
// Data

export type AdminDataState<T> =
  | { status: 'loading'; data: null; error: null }
  | { status: 'ready'; data: T; error: null }
  | { status: 'forbidden'; data: null; error: string; code?: string }
  | { status: 'error'; data: T | null; error: string };

/**
 * Loads one admin read model. `path` null waits. With `refreshMs` it reloads quietly while the tab is visible:
 * the old data stays on screen, and a failed refresh keeps it and reports the error.
 */
export function useAdminData<T>(path: string | null, options: { refreshMs?: number } = {}) {
  const { token } = useAuth();
  const [state, setState] = useState<AdminDataState<T>>({ status: 'loading', data: null, error: null });
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const ticket = useRef(0);
  const dataRef = useRef<T | null>(null);

  const load = useCallback(async (quiet: boolean) => {
    if (!token || !path) return;
    const mine = ++ticket.current;
    if (quiet) setRefreshing(true);
    else setState({ status: 'loading', data: null, error: null });
    const res = await apiRequest<T>(path, { token });
    if (mine !== ticket.current) return;
    setRefreshing(false);
    if (res.ok && res.json.data !== undefined) {
      dataRef.current = res.json.data;
      setState({ status: 'ready', data: res.json.data, error: null });
      setUpdatedAt(Date.now());
      return;
    }
    if (res.status === 401 || res.status === 403) {
      dataRef.current = null;
      setState({
        status: 'forbidden', data: null, code: res.json.errorCode,
        error: typeof res.json.error === 'string' && res.json.error ? res.json.error : 'You do not have access to this.',
      });
      return;
    }
    const message = typeof res.json.error === 'string' && res.json.error ? res.json.error : 'Could not load this. Try again.';
    setState({ status: 'error', data: quiet ? dataRef.current : null, error: message });
  }, [path, token]);

  // A new path (filters, page) starts from its own loading state rather than the old rows.
  useEffect(() => { dataRef.current = null; void load(false); }, [load]);

  useEffect(() => {
    if (!options.refreshMs) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, options.refreshMs);
    return () => window.clearInterval(timer);
  }, [load, options.refreshMs]);

  const reload = useCallback(() => load(dataRef.current !== null), [load]);
  return { ...state, refreshing, updatedAt, reload };
}

/** A query string from the set values only. */
export function queryString(params: Record<string, string | number | null | undefined>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== null && value !== undefined && value !== '') search.set(key, String(value));
  const text = search.toString();
  return text ? `?${text}` : '';
}

/** A value that settles after the person stops typing. */
export function useDebounced<T>(value: T, ms = 300) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

// -----------------------------------------------------------------------------------------------------------------
// Page frame

export function AdminPage({
  title, description, actions, children,
}: { title: string; description?: string; actions?: React.ReactNode; children: React.ReactNode }) {
  useEffect(() => { document.title = `${title} · Admin · Clip Network`; }, [title]);
  const pathname = usePathname() ?? '/admin';
  const place = adminPlace(pathname);
  return (
    <div className="mx-auto w-full max-w-[1400px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      {/* The landing page's masthead: a timecode section marker over a poster headline. */}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-4 border-b border-border pb-5">
        <div className="min-w-0 max-w-3xl">
          {place && <Timecode code={place.code} label={place.group} className="mb-3" />}
          <PosterTitle text={title} className="keep-poster text-balance text-[34px] sm:text-[44px]" />
          {description && <p className="mt-2.5 max-w-2xl text-sm leading-relaxed text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {/* A page is a stack of Sections: what needs staff first, then the main list, then the rest. */}
      <PageStack>{children}</PageStack>
    </div>
  );
}

/**
 * A bordered unit with its own header row (the shared `Panel`), with content flush to the border: tables, charts,
 * lists. Inside a `Section` pass `as="h3"`. `meta` is the one-line description under the title; counts go in `count`.
 */
export function Panel({
  title, count, meta, actions, children, className, bodyClassName, as = 'h2',
}: {
  title: React.ReactNode; count?: React.ReactNode; meta?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode;
  className?: string; bodyClassName?: string; as?: 'h2' | 'h3';
}) {
  return (
    <SectionPanel
      title={title}
      count={count}
      description={meta}
      action={actions}
      as={as}
      className={cn('min-w-0', className)}
      bodyClassName={cn('min-w-0 p-0', bodyClassName)}
    >
      {children}
    </SectionPanel>
  );
}

/** A bordered box with no header, for a table or list whose title is the Section above it. */
export function Frame({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('min-w-0 overflow-hidden rounded-lg border border-border surface', className)}>{children}</div>;
}

// -----------------------------------------------------------------------------------------------------------------
// Figures

export type SpecItem = {
  label: string;
  value: React.ReactNode;
  /** A short line under the value: the comparison or what the figure counts. */
  note?: React.ReactNode;
  /** Signed percentage against the previous period. */
  change?: number | null;
  tone?: 'default' | 'danger' | 'warning' | 'success';
  href?: string;
};

/**
 * Admin figures as the shared `StatStrip` cells: the tone colours the value, and the change mark leads the note.
 * Pass at most four figures per strip; a longer set reads better as two labelled strips.
 */
export function toStats(items: SpecItem[]): Stat[] {
  return items.map((item) => ({
    label: item.label,
    href: item.href,
    value: item.tone && item.tone !== 'default' ? (
      <span className={cn(item.tone === 'danger' && 'text-destructive', item.tone === 'warning' && 'text-warning', item.tone === 'success' && 'text-success')}>
        {item.value}
      </span>
    ) : item.value,
    sub: item.note !== undefined || (item.change !== undefined && item.change !== null) ? (
      <>
        {item.change !== undefined && item.change !== null && <><ChangeMark value={item.change} />{' '}</>}
        {item.note}
      </>
    ) : undefined,
  }));
}

export function ChangeMark({ value }: { value: number | null | undefined }) {
  if (value === undefined) return null;
  // Nothing to compare with: no mark (a bare "new" ran into the note after it); the note says what the figure is.
  if (value === null) return null;
  if (value === 0) return <span className="font-mono">no change</span>;
  return (
    <span className={cn('font-mono', value > 0 ? 'text-success' : 'text-destructive')}>
      <span aria-hidden>{value > 0 ? '▲' : '▼'}</span>
      <span className="sr-only">{value > 0 ? 'up' : 'down'}</span> {Math.abs(value)}%
    </span>
  );
}

// -----------------------------------------------------------------------------------------------------------------
// States

export function LoadingPanel({ label = 'Loading', rows = 5, className }: { label?: string; rows?: number; className?: string }) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className={cn('rounded-lg border border-border surface p-4', className)}>
      <span className="sr-only">{label}…</span>
      <Skeleton className="h-3 w-40" />
      <div className="mt-4 space-y-3">
        {Array.from({ length: rows }, (_, i) => <Skeleton key={i} className={cn('h-4', i % 3 === 2 ? 'w-2/3' : 'w-full')} />)}
      </div>
    </div>
  );
}

/** The `StatStrip` while its figures load: same sheet, same columns. */
export function LoadingSheet({ count = 4 }: { count?: number }) {
  const columns = count >= 4 ? 'lg:grid-cols-4' : count === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2';
  return (
    <div role="status" aria-busy="true" className={cn('grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border', columns)}>
      <span className="sr-only">Loading figures…</span>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="bg-card px-4 py-3.5">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="mt-2.5 h-6 w-16" />
          <Skeleton className="mt-2 h-3 w-24" />
        </div>
      ))}
    </div>
  );
}

/** A load that failed, with Try again: the app's LoadError, so admin errors read like every other page's. */
export function ErrorPanel({ message, onRetry, className }: { message: string; onRetry?: () => void; className?: string }) {
  return onRetry ? <LoadError message={message} onRetry={onRetry} className={className} /> : <Alert variant="destructive" className={className}>{message}</Alert>;
}

/** The API refused: not a company admin, signed out, or two-step sign-in missing. */
export function ForbiddenPanel({ message, code }: { message: string; code?: string }) {
  const needs2fa = code === 'ADMIN_2FA_REQUIRED';
  return (
    <EmptyState
      icon={Lock}
      title={needs2fa ? 'Turn on two-step sign-in first' : 'This area is for Clip Network staff'}
      description={needs2fa ? message : 'Your account cannot open admin tools. If you should have access, ask another company admin.'}
      action={needs2fa ? { label: 'Open security settings', href: '/settings/profile' } : { label: 'Back to your workspace', href: '/dashboard' }}
    />
  );
}

/**
 * The standard switch over a data state: loading placeholder, permission screen, error with retry (keeping
 * any data already shown), then the content.
 */
export function DataBoundary<T>({
  state, loading, children,
}: {
  state: { status: AdminDataState<T>['status']; data: T | null; error: string | null; code?: string; reload: () => void };
  loading?: React.ReactNode;
  children: (data: T) => React.ReactNode;
}) {
  if (state.status === 'loading') return <>{loading ?? <LoadingPanel />}</>;
  if (state.status === 'forbidden') return <ForbiddenPanel message={state.error ?? ''} code={state.code} />;
  if (state.status === 'error' && !state.data) return <ErrorPanel message={state.error ?? 'Could not load this.'} onRetry={state.reload} />;
  return (
    <>
      {state.status === 'error' && <ErrorPanel message={`Showing the last loaded figures. ${state.error}`} onRetry={state.reload} />}
      {state.data !== null && children(state.data)}
    </>
  );
}

export { EmptyState };

/** An empty cell or figure in words, muted so it reads as absence rather than as a value. */
export function EmptyValue({ children = EMPTY_VALUE, className }: { children?: React.ReactNode; className?: string }) {
  return <span className={cn('text-muted-foreground', className)}>{children}</span>;
}

/** "Updated 2 min ago" with a refresh button. */
export function RefreshControl({ updatedAt, refreshing, onRefresh }: { updatedAt: number | null; refreshing: boolean; onRefresh: () => void }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="flex items-center gap-2">
      <span className="hidden font-mono text-xs text-muted-foreground sm:inline" aria-live="polite">
        {refreshing ? 'Updating…' : updatedAt ? `Updated ${timeAgo(updatedAt)}` : ''}
      </span>
      <Button size="sm" variant="outline" onClick={onRefresh} disabled={refreshing} aria-label="Refresh">
        <RefreshCw aria-hidden className={cn('h-3.5 w-3.5', refreshing && 'animate-spin motion-reduce:animate-none')} />
        <span className="sm:hidden">Refresh</span>
      </Button>
    </div>
  );
}

// -----------------------------------------------------------------------------------------------------------------
// Controls

/**
 * A pick-one set in the console's compact size, on the kit's ToggleGroup: one Tab stop, arrow keys between options,
 * and the chosen option drawn as everywhere else in the app.
 */
export function Segmented<V extends string | number>({
  label, value, options, onChange, className,
}: { label: string; value: V; options: Array<{ value: V; label: string }>; onChange: (value: V) => void; className?: string }) {
  return (
    <ToggleGroup
      aria-label={label}
      quiet
      value={String(value)}
      onValueChange={(next) => { const option = options.find((o) => String(o.value) === next); if (option) onChange(option.value); }}
      className={cn('inline-flex max-w-full flex-nowrap gap-0.5 overflow-x-auto rounded-md border border-border bg-card p-0.5', className)}
    >
      {options.map((option) => (
        <ToggleGroupItem key={String(option.value)} value={String(option.value)} className="h-7 shrink-0 rounded-[4px] px-2.5 font-mono text-xs">
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

export function SearchBox({ value, onChange, placeholder, label }: { value: string; onChange: (value: string) => void; placeholder: string; label: string }) {
  return (
    <div className="relative w-full sm:w-72">
      <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        className="h-9 w-full rounded-md border border-input bg-background pl-8 pr-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
      />
    </div>
  );
}

export function SelectFilter({
  label, value, options, onChange,
}: { label: string; value: string; options: Array<{ value: string; label: string }>; onChange: (value: string) => void }) {
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      <span className="font-mono text-xs">{label}</span>
      <NativeSelect value={value} onChange={(e) => onChange(e.target.value)} className="w-auto px-2">
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </NativeSelect>
    </label>
  );
}

export function Toolbar({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">{children}</div>;
}

export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const first = total ? (page - 1) * pageSize + 1 : 0;
  const last = Math.min(total, page * pageSize);
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-3 border-t border-border px-4 py-2.5">
      <span className="font-mono text-xs text-muted-foreground">{first}–{last} of {total}</span>
      <div className="flex items-center gap-1.5">
        <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page"><ChevronLeft aria-hidden className="h-3.5 w-3.5" /></Button>
        <span className="font-mono text-xs text-muted-foreground">{page} / {pages}</span>
        <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page"><ChevronRight aria-hidden className="h-3.5 w-3.5" /></Button>
      </div>
    </nav>
  );
}

// -----------------------------------------------------------------------------------------------------------------
// Tables

/** `compact` drops the 640px minimum width, for short tables in half-width panels. */
export function DataTable({ children, label, compact = false }: { children: React.ReactNode; label: string; compact?: boolean }) {
  return (
    <div className="relative overflow-x-auto">
      <table aria-label={label} className={cn('w-full text-left text-sm', !compact && 'min-w-[640px]')}>{children}</table>
    </div>
  );
}

export function Th({ children, align = 'left', className }: { children?: React.ReactNode; align?: 'left' | 'right'; className?: string }) {
  return <th scope="col" className={cn('whitespace-nowrap border-b border-border px-4 py-2 font-mono text-xs font-normal text-muted-foreground', align === 'right' && 'text-right', className)}>{children}</th>;
}

export function Td({ children, align = 'left', className }: { children?: React.ReactNode; align?: 'left' | 'right'; className?: string }) {
  return <td className={cn('px-4 py-2.5 align-middle', align === 'right' && 'text-right tabular-nums', className)}>{children}</td>;
}

/** A table row that opens a detail drawer: the whole row is clickable, the name is the keyboard target. */
export function RowButton({ onOpen, children, label }: { onOpen: () => void; children: React.ReactNode; label: string }) {
  return (
    <button type="button" onClick={onOpen} aria-label={label} className="text-left font-medium outline-none hover:underline focus-visible:rounded focus-visible:ring-2 focus-visible:ring-ring">
      {children}
    </button>
  );
}

// -----------------------------------------------------------------------------------------------------------------
// Detail drawer

/**
 * A detail view that slides over from the right (full width on phones). Native <dialog>: focus is trapped,
 * Escape and the backdrop close it.
 */
export function DetailDrawer({
  open, onClose, title, subtitle, children, footer,
}: { open: boolean; onClose: () => void; title: string; subtitle?: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
      className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-dvh w-full max-w-xl overflow-hidden border-l border-border bg-background p-0 text-foreground shadow-2xl backdrop:bg-black/55 admin-drawer"
    >
      {open && (
        <div className="flex h-full flex-col">
          <header className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
            <div className="min-w-0">
              <h2 id={titleId} className="truncate font-display text-lg font-semibold">{title}</h2>
              {subtitle && <div className="mt-0.5 text-xs text-muted-foreground">{subtitle}</div>}
            </div>
            <Button size="icon" variant="ghost" onClick={onClose} aria-label="Close"><X aria-hidden className="h-4 w-4" /></Button>
          </header>
          <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">{children}</div>
          {footer && <footer className="flex flex-wrap items-center gap-2 border-t border-border px-5 py-3">{footer}</footer>}
        </div>
      )}
    </dialog>
  );
}

/** A labelled list of facts inside a drawer. */
export function FactList({ items }: { items: Array<{ label: string; value: React.ReactNode }> }) {
  return (
    <dl className="divide-y divide-border rounded-md border border-border">
      {items.map((item) => (
        <div key={item.label} className="grid grid-cols-[9rem_1fr] gap-3 px-3 py-2 text-sm">
          <dt className="font-mono text-xs leading-5 text-muted-foreground">{item.label}</dt>
          <dd className="min-w-0 break-words">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function DrawerSection({ title, count, children, icon: Icon }: { title: string; count?: React.ReactNode; children: React.ReactNode; icon?: LucideIcon }) {
  return (
    <section className="space-y-2">
      <SectionTitle
        as="h3"
        className="text-sm"
        count={count}
        title={<span className="inline-flex items-center gap-1.5">{Icon && <Icon aria-hidden className="h-3.5 w-3.5 text-muted-foreground" />}{title}</span>}
      />
      {children}
    </section>
  );
}

// -----------------------------------------------------------------------------------------------------------------
// Charts: shared colours from theme tokens, so both themes work.

export const CHART = {
  ink: 'hsl(var(--foreground))',
  soft: 'hsl(var(--muted-foreground))',
  grid: 'hsl(var(--border))',
  live: 'hsl(var(--primary))',
  good: 'hsl(var(--success))',
  warn: 'hsl(var(--warning))',
  bad: 'hsl(var(--destructive))',
  card: 'hsl(var(--card))',
  axis: { fontSize: 12, fontFamily: 'var(--font-mono), ui-monospace, monospace', fill: 'hsl(var(--muted-foreground))' },
  tooltip: {
    contentStyle: { background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 6, fontSize: 12 },
    labelStyle: { color: 'hsl(var(--muted-foreground))', fontFamily: 'var(--font-mono), monospace', fontSize: 12 },
    itemStyle: { color: 'hsl(var(--foreground))' },
    cursor: { fill: 'hsl(var(--secondary))', opacity: 0.5 },
  },
} as const;

/** Horizontal bars as plain rows: label, bar, mono count. */
export function BarList({ rows, label, color = CHART.soft, onSelect, selected }: {
  rows: Array<{ key: string; label: string; value: number; display?: string }>; label: string; color?: string;
  /** Makes each label a button, for a list that filters the page. Choosing the selected row again clears it. */
  onSelect?: (key: string) => void;
  selected?: string;
}) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  return (
    <ul aria-label={label} className="divide-y divide-border">
      {rows.map((row) => (
        <li key={row.key} className={cn('grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 px-4 py-2 text-sm', selected === row.key && 'bg-secondary/60')}>
          {onSelect ? (
            <button
              type="button"
              onClick={() => onSelect(row.key)}
              aria-pressed={selected === row.key}
              className="truncate text-left outline-none hover:underline focus-visible:rounded focus-visible:ring-2 focus-visible:ring-ring"
            >
              {row.label}
            </button>
          ) : <span className="truncate">{row.label}</span>}
          <span aria-hidden className="h-1.5 overflow-hidden rounded-full bg-secondary">
            <span className="block h-full rounded-full" style={{ width: `${Math.max(2, (row.value / max) * 100)}%`, background: color }} />
          </span>
          <span className="font-mono text-xs tabular-nums text-muted-foreground">{row.display ?? formatNumber(row.value)}</span>
        </li>
      ))}
    </ul>
  );
}

/** A row's share of a column total, as a thin bar and an optional percent. For table cells beside the number. */
export function ShareBar({ value, total, color = CHART.soft, showPct = false }: { value: number; total: number; color?: string; showPct?: boolean }) {
  const pct = total > 0 ? Math.max(0, (value / total) * 100) : 0;
  return (
    <span className="flex min-w-[5rem] items-center gap-2">
      <span aria-hidden className="block h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
        <span className="block h-full rounded-full" style={{ width: `${Math.min(100, pct)}%`, background: color }} />
      </span>
      {showPct && <span className="w-9 text-right font-mono text-xs tabular-nums text-muted-foreground">{Math.round(pct)}%</span>}
    </span>
  );
}

/**
 * Typical against slowest-5% time on one shared scale: a solid bar to the typical time, a faint one on to the slow
 * tail. Rows in a table share `max`, so a long tail stands out down the column. Decorative: the cells beside it
 * carry the numbers.
 */
export function RangeBar({ typical, slow, max, warn = false }: { typical: number; slow: number; max: number; warn?: boolean }) {
  const pct = (v: number) => `${max > 0 ? Math.min(100, Math.max(0, (v / max) * 100)) : 0}%`;
  return (
    <span aria-hidden className="relative block h-1.5 w-full min-w-[5rem] overflow-hidden rounded-full bg-secondary">
      <span className="absolute inset-y-0 left-0 rounded-full opacity-40" style={{ width: pct(Math.max(typical, slow)), background: warn ? CHART.warn : CHART.soft }} />
      <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: pct(typical), background: CHART.ink }} />
    </span>
  );
}

/**
 * One bar per UTC day, as plain blocks (no chart library, so every admin page stays light). Hovering a bar shows its
 * day and count; the caller's `label` is the screen-reader summary. Days with nothing show a faint stub, so a quiet
 * day still reads as a day.
 */
export function DailyBars({ points, label, color = CHART.soft, unit }: {
  points: Array<{ start: string; count: number }>;
  label: string;
  color?: string;
  /** Singular and plural nouns for the hover text, e.g. ['sign-up', 'sign-ups']. */
  unit: [string, string];
}) {
  const max = Math.max(1, ...points.map((p) => p.count));
  const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return (
    <figure className="px-4 pb-3 pt-4">
      <div role="img" aria-label={label} className="flex h-24 items-end justify-between gap-[3px]">
        {points.map((p) => (
          <span
            key={p.start}
            title={`${day(p.start)}: ${formatNumber(p.count)} ${p.count === 1 ? unit[0] : unit[1]}`}
            className="min-w-0 max-w-8 flex-1 rounded-t-[2px]"
            style={{ height: p.count ? `${Math.max(6, (p.count / max) * 100)}%` : '2px', background: p.count ? color : CHART.grid }}
          />
        ))}
      </div>
      {points.length > 0 && (
        <figcaption className="mt-2 flex justify-between font-mono text-xs tabular-nums text-muted-foreground">
          <span>{day(points[0]!.start)}</span>
          <span>{day(points[points.length - 1]!.start)}</span>
        </figcaption>
      )}
    </figure>
  );
}

/** A legend row of coloured keys (Recharts' own legend is hard to style in both themes). */
export function ChartKey({ items }: { items: Array<{ label: string; color: string; dashed?: boolean }> }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 px-4 pt-3 text-xs text-muted-foreground">
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">
          <span aria-hidden className={cn('h-0.5 w-3.5', item.dashed && 'border-t border-dashed bg-transparent')} style={item.dashed ? { borderColor: item.color } : { background: item.color }} />
          {item.label}
        </li>
      ))}
    </ul>
  );
}
