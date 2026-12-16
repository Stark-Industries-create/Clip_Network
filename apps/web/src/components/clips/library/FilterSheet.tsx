'use client';

import React, { useEffect, useId, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { CLIP_GROUPINGS } from '@/lib/clip-groups';
import { ChoiceRows, SORT_OPTIONS, StatusList, railLabel, type RailProps } from './FilterRail';

/**
 * A panel that slides up from the bottom of a phone screen, on the native <dialog>: focus stays inside, Esc and a
 * tap on the dimmed page close it, and the page behind cannot be used meanwhile. Corners stay at 6 px.
 */
export function Sheet({ open, onClose, title, children, footer }: {
  open: boolean; onClose: () => void; title: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode;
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
      className="fixed inset-x-0 bottom-0 top-auto m-0 max-h-[85dvh] w-full max-w-none overflow-y-auto rounded-t-md border-t border-border bg-card p-0 text-card-foreground backdrop:bg-black/60">
      {open && (
        <div className="pb-[env(safe-area-inset-bottom)]">
          <div className="border-b border-border px-4 py-3">
            <h2 id={titleId} className="font-display text-[15px] font-semibold">{title}</h2>
          </div>
          <div className="px-4 py-3">{children}</div>
          {footer && <div className="flex gap-2 border-t border-border px-4 py-3">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

/** The phone's Filters sheet: every Status (with More), Group by, Order, Clear filters and Done. Choices apply at once. */
export function FilterSheet({ open, onClose, recordingMode, ...rail }: RailProps & { open: boolean; onClose: () => void; recordingMode: boolean }) {
  return (
    <Sheet open={open} onClose={onClose} title="Filters"
      footer={(
        <>
          {rail.canClear && <Button variant="ghost" className="h-11 flex-1" onClick={rail.onClear}>Clear filters</Button>}
          <Button variant="outline" className="h-11 flex-1" onClick={onClose}>Done</Button>
        </>
      )}>
      <div className="space-y-6">
        <div className="space-y-2">
          <p className={railLabel}>Status</p>
          <StatusList value={rail.status} onChange={rail.setStatus} counts={rail.counts} />
        </div>
        {!recordingMode && (
          <>
            <div className="space-y-2">
              <p className={railLabel}>Group by</p>
              <ChoiceRows label="Group by" options={CLIP_GROUPINGS} value={rail.group} onChange={rail.setGroup} />
            </div>
            <div className="space-y-2">
              <p className={railLabel}>Order</p>
              <ChoiceRows label="Order" options={SORT_OPTIONS} value={rail.sort} onChange={rail.setSort} />
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}
