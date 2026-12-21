import * as React from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * The page structure every signed-in page uses (docs/FRONTEND_REFERENCE.md section 13):
 *
 * - `PageStack` spaces a page's sections evenly, so every page has the same rhythm.
 * - `Section` is one titled part of a page: a ruled header (title, an optional count in mono, an optional one-line
 *   description, actions on the right), then its content. The rule under the header is what separates parts of
 *   a page, not a card around each one.
 * - `Panel` is a bordered box with its own header row, for content that reads as one unit (a form group in
 *   Settings, a list whose rows share a border). Never put a Panel inside another Panel.
 * - `StatStrip` is a row of numbers as one ruled sheet, each cell a link to the page that moves it, instead of
 *   a wall of separate number cards.
 */

export function PageStack({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div className={cn('space-y-10', className)}>{children}</div>;
}

function useHeadingId(id?: string) {
  const generated = React.useId();
  return id ? `${id}-title` : `section-${generated.replace(/:/g, '')}`;
}

export function SectionTitle({ id, title, count, as: Tag = 'h2', className }: {
  id?: string; title: React.ReactNode; count?: React.ReactNode; as?: 'h2' | 'h3'; className?: string;
}) {
  return (
    <Tag id={id} className={cn('flex min-w-0 items-baseline gap-2 font-display text-[15px] font-semibold leading-6', className)}>
      <span className="min-w-0 truncate">{title}</span>
      {count !== undefined && count !== null && count !== false && (
        <span className="shrink-0 font-mono text-xs font-normal tabular-nums text-muted-foreground">{count}</span>
      )}
    </Tag>
  );
}

export function Section({ id, title, count, description, action, className, headerClassName, as = 'h2', children }: {
  /** Anchor for links to this part of the page; also names the heading. */
  id?: string;
  title: React.ReactNode;
  count?: React.ReactNode;
  description?: React.ReactNode;
  /** Buttons or a "See all" link on the right of the header. */
  action?: React.ReactNode;
  className?: string;
  headerClassName?: string;
  as?: 'h2' | 'h3';
  children?: React.ReactNode;
}) {
  const headingId = useHeadingId(id);
  return (
    <section id={id} aria-labelledby={headingId} className={cn('scroll-mt-20 space-y-4', className)}>
      <header className={cn('flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b border-border pb-2.5', headerClassName)}>
        <div className="min-w-0 space-y-0.5">
          <SectionTitle id={headingId} title={title} count={count} as={as} />
          {description && <p className="max-w-2xl text-[13px] leading-relaxed text-muted-foreground">{description}</p>}
        </div>
        {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
      </header>
      {children}
    </section>
  );
}

export function Panel({ id, live, title, count, description, action, className, bodyClassName, as = 'h2', tone = 'default', children }: {
  /** Anchor for links to this panel. */
  id?: string;
  /** Announce changes to screen readers (a progress panel). */
  live?: boolean;
  title?: React.ReactNode;
  count?: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  /** Padding of the body; pass `p-0` for lists whose rows carry their own padding. */
  bodyClassName?: string;
  as?: 'h2' | 'h3';
  /** `danger` for irreversible settings such as deleting the workspace. */
  tone?: 'default' | 'danger';
  children?: React.ReactNode;
}) {
  const headingId = useHeadingId();
  return (
    <section
      id={id}
      aria-labelledby={title ? headingId : undefined}
      aria-live={live ? 'polite' : undefined}
      className={cn('scroll-mt-20 overflow-hidden rounded-lg border surface', tone === 'danger' ? 'border-destructive/40' : 'border-border', className)}
    >
      {title && (
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border px-5 py-3">
          <div className="min-w-0 space-y-0.5">
            <SectionTitle id={headingId} title={title} count={count} as={as} className={cn('text-sm', tone === 'danger' && 'text-destructive')} />
            {description && <p className="text-[13px] leading-relaxed text-muted-foreground">{description}</p>}
          </div>
          {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
        </header>
      )}
      <div className={cn('p-5', bodyClassName)}>{children}</div>
    </section>
  );
}

export type Stat = { label: string; value: React.ReactNode; sub?: React.ReactNode; href?: string };

/**
 * `narrow` keeps two columns at every width, for a side column; otherwise four (or three) cells sit in one row on
 * wide screens.
 */
export function StatStrip({ stats, className, narrow = false }: { stats: Stat[]; className?: string; narrow?: boolean }) {
  const count = stats.length;
  // Cells per row on wider screens: three (or six) cells sit in rows of three from `sm`, five in one row from `lg`,
  // anything else in rows of four from `lg`. Phones always show two columns.
  const perRow = narrow ? 2 : count === 3 || count === 6 ? 3 : count === 5 ? 5 : count >= 4 ? 4 : 2;
  const columns = perRow === 3 ? 'sm:grid-cols-3' : perRow === 5 ? 'lg:grid-cols-5' : perRow === 4 ? 'lg:grid-cols-4' : '';
  return (
    <div className={cn('grid grid-cols-2 overflow-hidden rounded-lg border border-border surface', columns, className)}>
      {stats.map((stat, index) => {
        const body = (
          <>
            {/* A label wraps to a second line rather than losing its last words ("Signed in, last 30 days" on a phone). */}
            <p className="flex items-start justify-between gap-2 font-mono text-xs leading-4 text-muted-foreground">
              <span className="line-clamp-2 [overflow-wrap:anywhere]">{stat.label}</span>
              {stat.href && (
                <ArrowRight aria-hidden className="h-3 w-3 shrink-0 opacity-0 transition-opacity duration-150 ease-out group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none" />
              )}
            </p>
            <p className="mt-1.5 font-display text-xl font-semibold leading-7 tabular-nums">{stat.value}</p>
            {stat.sub && (
              <p className="mt-0.5 truncate text-xs leading-4 text-muted-foreground" title={typeof stat.sub === 'string' ? stat.sub : undefined}>
                {stat.sub}
              </p>
            )}
          </>
        );
        // Rules between cells. On phones: a left rule on the second of each pair, a top rule from the second row on.
        // From the breakpoint: a left rule on every cell but the first of its row, a top rule from the second row on.
        const firstInRow = index % perRow === 0;
        const firstRow = index < perRow;
        const cell = cn(
          'block min-w-0 border-border px-4 py-3.5',
          index % 2 === 1 && 'border-l',
          index >= 2 && 'border-t',
          perRow === 3 && (firstInRow ? 'sm:border-l-0' : 'sm:border-l'),
          perRow === 3 && (firstRow ? 'sm:border-t-0' : 'sm:border-t'),
          (perRow === 4 || perRow === 5) && (firstInRow ? 'lg:border-l-0' : 'lg:border-l'),
          (perRow === 4 || perRow === 5) && (firstRow ? 'lg:border-t-0' : 'lg:border-t'),
        );
        return stat.href ? (
          <Link key={stat.label} href={stat.href}
            className={cn(cell, 'group outline-none transition-colors duration-150 ease-out motion-reduce:transition-none hover:bg-card focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring')}>
            {body}
          </Link>
        ) : <div key={stat.label} className={cell}>{body}</div>;
      })}
    </div>
  );
}
