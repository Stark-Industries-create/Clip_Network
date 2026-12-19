import * as React from 'react';
import Link from 'next/link';
import type { LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export type EmptyAction = { label: string; href?: string; onClick?: () => void; icon?: LucideIcon };

function ActionButton({ action, variant }: { action: EmptyAction; variant: 'default' | 'ghost' }) {
  const Icon = action.icon;
  const inner = <>{Icon && <Icon className="h-4 w-4" aria-hidden />}{action.label}</>;
  if (action.href) {
    return <Button variant={variant} asChild><Link href={action.href}>{inner}</Link></Button>;
  }
  return <Button variant={variant} onClick={action.onClick}>{inner}</Button>;
}

/**
 * What a page shows before it has anything in it: a short title, at most one plain sentence saying what appears
 * here, and the one step that fills it (the primary button). Keep to one action; `secondary` is for the rare case
 * where clearing a filter is the only other way forward. Never leave an empty page without a way forward.
 */
export function EmptyState({
  icon: Icon, title, description, action, secondary, className, compact = false,
}: {
  icon?: LucideIcon;
  title: string;
  description?: React.ReactNode;
  action?: EmptyAction;
  secondary?: EmptyAction;
  className?: string;
  /** Smaller padding for empty panels inside a page, rather than a whole empty page. */
  compact?: boolean;
}) {
  return (
    <div className={cn(
      'flex flex-col items-center justify-center rounded-xl border border-dashed border-border text-center',
      compact ? 'gap-2.5 px-4 py-8' : 'gap-3 px-6 py-14 sm:py-16',
      className,
    )}>
      {/* A plain grey icon: the title and the one action carry the page, not a coloured badge. */}
      {Icon && <Icon className={cn('text-muted-foreground', compact ? 'h-4 w-4' : 'h-5 w-5')} aria-hidden />}
      <div className="max-w-sm space-y-1">
        <p className={cn('font-display font-semibold', compact ? 'text-sm' : 'text-base')}>{title}</p>
        {description && <p className="text-sm leading-relaxed text-muted-foreground">{description}</p>}
      </div>
      {(action || secondary) && (
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
          {action && <ActionButton action={action} variant="default" />}
          {secondary && <ActionButton action={secondary} variant="ghost" />}
        </div>
      )}
    </div>
  );
}
