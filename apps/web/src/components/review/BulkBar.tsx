'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { ARM_GUARD_MS, bulkLabels } from './review-ui';

export { ARM_GUARD_MS, bulkLabels } from './review-ui';

/** Which group action is waiting for its second click. */
export type BulkArmed = null | 'approve-all' | 'approve' | 'reject';

export interface BulkBarProps {
  /** Clips ticked now. With the all-waiting scope chosen this is every waiting clip that passes its checks. */
  selectedCount: number;
  /** k: clips shown that pass their checks (the ones "Select all shown" ticks). */
  shownPassing: number;
  /** N: every waiting clip that passes its checks, shown or not. */
  allPassing: number;
  /** Every shown clip that passes its checks is ticked. */
  allShownSelected: boolean;
  /** The reviewer chose "Select all {N} that pass their checks". */
  allScope: boolean;
  armed: BulkArmed;
  /** A group decision is on its way: every control waits. */
  busy: boolean;
  onSelectAllShown(checked: boolean): void;
  onSelectAllPassing(): void;
  onClear(): void;
  /** First click on Approve all, Approve {n} or Reject {n}. */
  onArm(kind: Exclude<BulkArmed, null>): void;
  onCancel(): void;
  /** Second click. Clicks within ARM_GUARD_MS of arming are ignored here, so a double click never confirms. */
  onConfirm(kind: Exclude<BulkArmed, null>): void;
  /** 'header' sits in the Up next header; 'mobile' is fixed to the bottom of a phone screen. */
  layout?: 'header' | 'mobile';
  className?: string;
}

/**
 * Select mode's controls: the select-all scope said in words (shown clips first, then every waiting clip that passes
 * its checks, as mail apps do), and group actions that each need a second click. An armed approve is the one lime
 * button on screen; the page drops the stage's Approve to outline meanwhile.
 */
export function BulkBar({
  selectedCount, shownPassing, allPassing, allShownSelected, allScope, armed, busy,
  onSelectAllShown, onSelectAllPassing, onClear, onArm, onCancel, onConfirm, layout = 'header', className,
}: BulkBarProps) {
  const armedAt = React.useRef(0);
  React.useEffect(() => { if (armed) armedAt.current = Date.now(); }, [armed]);
  const confirm = (kind: Exclude<BulkArmed, null>) => {
    if (Date.now() - armedAt.current < ARM_GUARD_MS) return;
    onConfirm(kind);
  };
  const labels = bulkLabels(selectedCount, allPassing);
  const big = layout === 'mobile';
  const size = big ? undefined : 'sm';
  const tall = big ? 'h-11' : undefined;

  const actions = selectedCount === 0 ? (
    allPassing >= 2 && (
      armed === 'approve-all' ? (
        <>
          <Button size={size} className={tall} disabled={busy} onClick={() => confirm('approve-all')}>{labels.approveAllConfirm}</Button>
          <Button size={size} variant="ghost" className={tall} disabled={busy} onClick={onCancel}>Cancel</Button>
        </>
      ) : (
        <Button size={size} variant="outline" className={tall} disabled={busy} onClick={() => onArm('approve-all')}>{labels.approveAll}</Button>
      )
    )
  ) : armed === 'approve' ? (
    <>
      <Button size={size} className={tall} disabled={busy} onClick={() => confirm('approve')}>{labels.approveConfirm}</Button>
      <Button size={size} variant="ghost" className={tall} disabled={busy} onClick={onCancel}>Cancel</Button>
    </>
  ) : armed === 'reject' ? (
    <>
      <Button size={size} variant="destructive" className={tall} disabled={busy} onClick={() => confirm('reject')}>{labels.rejectConfirm}</Button>
      <Button size={size} variant="ghost" className={tall} disabled={busy} onClick={onCancel}>Cancel</Button>
    </>
  ) : (
    <>
      <Button size={size} variant="outline" className={tall} disabled={busy} onClick={() => onArm('approve')}>{labels.approve}</Button>
      <Button size={size} variant="outline" className={tall} disabled={busy} onClick={() => onArm('reject')}>{labels.reject}</Button>
      <Button size={size} variant="ghost" className={tall} disabled={busy} onClick={onClear}>Clear</Button>
    </>
  );

  const scope = allScope ? (
    <p className="flex flex-wrap items-center gap-x-2 text-[13px] text-muted-foreground">
      All {allPassing} that pass their checks are selected.
      <button type="button" className="text-foreground underline underline-offset-2" disabled={busy} onClick={onClear}>Clear</button>
    </p>
  ) : allShownSelected && shownPassing > 0 && allPassing > shownPassing ? (
    <p className="flex flex-wrap items-center gap-x-2 text-[13px] text-muted-foreground">
      All {shownPassing} shown are selected.
      <button type="button" className="text-foreground underline underline-offset-2" disabled={busy} onClick={onSelectAllPassing}>
        Select all {allPassing} that pass their checks
      </button>
    </p>
  ) : null;

  return (
    <div
      role="group"
      aria-label="Group decision"
      className={cn(
        'flex w-full flex-col gap-2',
        big
          ? 'fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background px-3 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:hidden'
          : 'py-1',
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <label className={cn('flex shrink-0 cursor-pointer items-center justify-center', big ? 'h-11 w-11' : 'h-8 w-8')}>
          <Checkbox aria-label="Select all shown clips that pass their checks" checked={allShownSelected && shownPassing > 0}
            disabled={busy || shownPassing === 0} onChange={(e) => onSelectAllShown(e.currentTarget.checked)} />
        </label>
        {selectedCount > 0 && <span className="font-mono text-xs tabular-nums text-muted-foreground">{selectedCount} selected</span>}
        <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>
      </div>
      {scope}
    </div>
  );
}
