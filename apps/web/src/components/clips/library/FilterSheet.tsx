'use client';

import React, { useEffect, useId, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { CLIP_GROUPINGS } from '@/lib/clip-groups';
import { ChoiceRows, SORT_OPTIONS, StatusList, filterLabel, type FilterProps } from './filters';

/**
 * A panel that slides up from the bottom of a phone screen, on the native <dialog>: focus stays inside, Esc and a
 * tap on the dimmed page close it, and the page behind cannot be used meanwhile. Corners stay at 6 px. `centered` makes it
 * a dialog in the middle of the screen from tablets up.
 */
export function Sheet({ open, onClose, title, children, footer, centered = false }: {
  open: boolean; onClose: () => void; title: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode; centered?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  return (
    <dialog ref={ref} aria-labelledby={titleId} onClose={onClose}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
      className={cn('fixed inset-x-0 bottom-0 top-auto m-0 max-h-[85dvh] w-full max-w-none overflow-y-auto rounded-t-md border-t border-border bg-card p-0 text-card-foreground open:max-md:animate-sheet backdrop:bg-black/40 dark:backdrop:bg-black/60',
        centered && 'md:inset-0 md:m-auto md:h-fit md:w-[640px] md:rounded-md md:border')}>
      {open && (
        <div className="pb-[env(safe-area-inset-bottom)]">
          <div className="border-b border-border px-4 py-3">
            <h2 id={titleId} className="font-display text-[15px] font-semibold">{title}</h2>
          </div>
          <div className="px-4 py-3">{children}</div>
          {footer && <div className="flex gap-2 border-t border-border px-4 py-3 md:justify-end">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

/** The Filters panel: every Status, Group by, Order, Clear filters and Done. Choices apply at once. A sheet on phones, a dialog with one column per question above that. */
export function FilterSheet({ open, onClose, recordingMode, ...filters }: FilterProps & { open: boolean; onClose: () => void; recordingMode: boolean }) {
  return (
    <Sheet open={open} onClose={onClose} title="Filters" centered
      footer={(
        <>
          {filters.canClear && <Button variant="ghost" className="h-11 flex-1 md:h-9 md:flex-none" onClick={filters.onClear}>Clear filters</Button>}
          <Button variant="outline" className="h-11 flex-1 md:h-9 md:flex-none" onClick={onClose}>Done</Button>
        </>
      )}>
      <div className={cn('space-y-6', !recordingMode && 'md:grid md:grid-cols-3 md:gap-6 md:space-y-0')}>
        <div className="space-y-2">
          <p className={filterLabel}>Status</p>
          <StatusList value={filters.status} onChange={filters.setStatus} counts={filters.counts} partial={filters.partial} />
        </div>
        {!recordingMode && (
          <>
            <div className="space-y-2">
              <p className={filterLabel}>Group by</p>
              <ChoiceRows label="Group by" options={CLIP_GROUPINGS} value={filters.group} onChange={filters.setGroup} />
            </div>
            <div className="space-y-2">
              <p className={filterLabel}>Order</p>
              <ChoiceRows label="Order" options={SORT_OPTIONS} value={filters.sort} onChange={filters.setSort} />
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}
