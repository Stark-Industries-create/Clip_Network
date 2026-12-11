import * as React from 'react';
import { cn } from '@/lib/utils';
import { humanize } from '@/lib/humanize';

/**
 * One colour language for every status in the app:
 * success (done, live, passed), warning (waiting on someone), info (on its way), danger (failed, needs action)
 * and neutral (nothing to act on: drafts, cancelled, a count of zero).
 */
export type StatusTone = 'success' | 'warning' | 'info' | 'danger' | 'neutral';

const SUCCESS = ['PUBLISHED', 'PUBLISHED_LIVE', 'PUBLISHED_SANDBOX', 'APPROVED', 'CONNECTED', 'ACTIVE', 'PAID', 'COMPLETED', 'PASSED', 'DONE', 'SUCCEEDED'];
const WARNING = ['PENDING', 'AWAITING_APPROVAL', 'NEEDS_REVIEW', 'CHANGES_REQUESTED', 'PAUSED', 'DUE'];
const INFO = ['SCHEDULED', 'QUEUED', 'RUNNING', 'PUBLISHING', 'PROCESSING', 'UPLOADING', 'IN_PROGRESS'];
const DANGER = ['FAILED', 'REJECTED', 'NEEDS_RECONNECT', 'DISCONNECTED', 'EXPIRED', 'PAST_DUE', 'TIMED_OUT', 'DISQUALIFIED', 'BLOCKED', 'ERROR'];

/** The tone for a status code such as PUBLISHED or AWAITING_APPROVAL; unknown codes are neutral. */
export function statusTone(status: string | null | undefined): StatusTone {
  const s = (status ?? '').toUpperCase();
  if (SUCCESS.includes(s)) return 'success';
  if (WARNING.includes(s)) return 'warning';
  if (INFO.includes(s)) return 'info';
  if (DANGER.includes(s)) return 'danger';
  return 'neutral';
}

/** Badge, dot and plain-text classes per tone (theme tokens only, so both themes work). */
export const TONE_CLASSES: Record<StatusTone, { badge: string; dot: string; text: string }> = {
  success: { badge: 'border-success/40 bg-success/10 text-success', dot: 'bg-success', text: 'text-success' },
  warning: { badge: 'border-warning/40 bg-warning/10 text-warning', dot: 'bg-warning', text: 'text-warning' },
  // On its way: plain white, so lime keeps meaning "the main action" and "live now".
  info: { badge: 'border-foreground/20 bg-foreground/[0.06] text-foreground', dot: 'bg-foreground/70', text: 'text-foreground' },
  danger: { badge: 'border-destructive/40 bg-destructive/10 text-destructive', dot: 'bg-destructive', text: 'text-destructive' },
  neutral: { badge: 'border-border bg-secondary/60 text-muted-foreground', dot: 'bg-muted-foreground', text: 'text-muted-foreground' },
};

export interface StatusBadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  /** A status code (PUBLISHED, PENDING, …); picks the tone and, without children, the label. */
  status?: string | null;
  /** Overrides the tone the status would get. */
  tone?: StatusTone;
  /** Show a small dot before the label. */
  dot?: boolean;
  size?: 'sm' | 'md';
}

/** A status pill in the shared colours. `<StatusBadge status="PUBLISHED" />` or `<StatusBadge tone="danger">Failed 2</StatusBadge>`. */
export function StatusBadge({ status, tone, dot = false, size = 'md', className, children, ...props }: StatusBadgeProps) {
  const t = tone ?? statusTone(status);
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[5px] border font-medium',
        size === 'sm' ? 'px-2 py-0 text-xs' : 'px-2.5 py-0.5 text-xs',
        TONE_CLASSES[t].badge,
        className,
      )}
      {...props}
    >
      {dot && <span aria-hidden="true" className={cn('h-1.5 w-1.5 rounded-full', TONE_CLASSES[t].dot)} />}
      {children ?? humanize(status ?? '')}
    </span>
  );
}

/** A count badge that only takes its colour when there is something to count ("Failed 0" stays neutral). */
export function CountBadge({ count, tone, label, size }: { count: number; tone: StatusTone; label: string; size?: 'sm' | 'md' }) {
  return <StatusBadge tone={count > 0 ? tone : 'neutral'} size={size}>{label} {count}</StatusBadge>;
}
