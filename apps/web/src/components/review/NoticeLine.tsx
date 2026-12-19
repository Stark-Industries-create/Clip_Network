'use client';

import * as React from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface NoticeLineProps {
  /** The sentence, such as "No accounts are connected, so approved clips cannot post yet." */
  text: string;
  /** The way to fix it, at the end of the line. */
  link?: { label: string; href: string };
  /** Shown as a small X when the notice can be put away (the after-approve connect hint). */
  onDismiss?(): void;
  className?: string;
}

/**
 * The one queue-wide notice (no account, no posting rule, or the after-approve connect hint). The page picks
 * which one by priority, so at most one line sits above the stage instead of a stack of banners.
 */
export function NoticeLine({ text, link, onDismiss, className }: NoticeLineProps) {
  return (
    <div role="status" className={cn('flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border border-l-2 border-l-warning bg-card px-3 py-2 text-sm', className)}>
      <span>{text}</span>
      {(link || onDismiss) && (
        <span className="ml-auto flex items-center gap-2">
          {link && <Link href={link.href} className="text-foreground underline underline-offset-2">{link.label}</Link>}
          {onDismiss && (
            <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Dismiss" onClick={onDismiss}>
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          )}
        </span>
      )}
    </div>
  );
}

export interface RefreshErrorLineProps {
  onRetry(): void;
  className?: string;
}

/**
 * A refresh failed while clips are already on screen: the stage keeps working on what was loaded, so this is one
 * slim line with Retry, not the full error panel that replaces an empty page.
 */
export function RefreshErrorLine({ onRetry, className }: RefreshErrorLineProps) {
  return (
    <div role="alert" className={cn('flex flex-wrap items-center gap-3 rounded-lg border border-border border-l-2 border-l-destructive bg-card px-3 py-2 text-sm', className)}>
      <span>Could not refresh the list. Showing what was loaded.</span>
      <Button variant="outline" size="sm" className="ml-auto" onClick={onRetry}>Try again</Button>
    </div>
  );
}
