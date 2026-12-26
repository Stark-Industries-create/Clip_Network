'use client';

import * as React from 'react';
import Link from 'next/link';
import { Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { warmEditor } from '@/components/clips/ClipPreviewActions';
import { useAuth } from '@/components/providers/AuthProvider';
import { approveLabel, primaryAction } from '@/components/review/review-ui';
import { RAIL_EDIT_ID } from '@/components/review/DecisionRail';
import type { ClipDestinations } from '@/components/clips/ReviewCard';
import type { ClipListItem } from '@/lib/saas-types';
import { cn } from '@/lib/utils';

export interface MobileDecisionBarProps {
  clip: ClipListItem;
  dest: ClipDestinations | undefined;
  canEdit: boolean;
  /** False while an approve confirm is armed in select mode, so only one lime button shows. */
  primaryLime: boolean;
  busy: boolean;
  fixing: boolean;
  editHref: string;
  onApprove(): void;
  onReject(): void;
  onFix(): void;
  /** Sends any pending decision before Edit leaves the page. */
  onBeforeNavigate(): void;
  className?: string;
}

/**
 * The phone's decision buttons, fixed to the bottom edge so Approve is always under the thumb without scrolling past
 * the clip. Reject and Edit are outlined; the one lime button is Approve, or Fix automatically when the clip failed
 * its checks. The page renders it only for reviewers and hides it in select mode, where BulkBar takes its place.
 * The page content needs `pb-24` below md so nothing sits under it.
 */
export function MobileDecisionBar({
  clip, dest, canEdit, primaryLime, busy, fixing, editHref, onApprove, onReject, onFix, onBeforeNavigate, className,
}: MobileDecisionBarProps) {
  const { token } = useAuth();
  const primary = primaryAction(clip, canEdit);
  const warm = () => warmEditor(token, clip.id);
  return (
    <div className={cn('fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background px-3 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:hidden', className)}>
      <div className="flex h-12 gap-2">
        <Button variant="outline" className={cn('h-12', primary ? 'w-24' : 'flex-1')} disabled={busy} aria-keyshortcuts="R" onClick={onReject}>Reject</Button>
        {canEdit && (
          <Button variant="outline" size="icon" className="h-12 w-12 shrink-0" asChild>
            {/* Same id as the rail's Edit (never on screen together): a 409 from Fix automatically focuses it. */}
            <Link id={RAIL_EDIT_ID} href={editHref} aria-label="Edit clip" aria-keyshortcuts="E" onClick={onBeforeNavigate} onPointerEnter={warm} onFocus={warm}>
              <Pencil className="h-4 w-4" aria-hidden="true" />
            </Link>
          </Button>
        )}
        {primary === 'approve' && (
          <Button className="h-12 flex-1" variant={primaryLime ? 'default' : 'outline'} disabled={busy} aria-keyshortcuts="A" onClick={onApprove}>
            {approveLabel(dest)}
          </Button>
        )}
        {primary === 'fix' && (
          <Button className="h-12 flex-1" variant={primaryLime ? 'default' : 'outline'} disabled={busy} pending={fixing} aria-keyshortcuts="F" onClick={onFix}>
            Fix automatically
          </Button>
        )}
      </div>
    </div>
  );
}
