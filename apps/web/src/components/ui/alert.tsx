import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { AlertTriangle, CircleAlert, Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/*
 * shadcn/ui's Alert (icon, title, description, `data-slot` parts), dressed in the kit: the card surface with a
 * hairline border tinted by the variant, and the colour carried by the icon. An optional `action` sits on the right,
 * so the fix is always next to the problem.
 */
const alertVariants = cva(
  'surface flex w-full flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2.5 text-sm text-foreground',
  {
    variants: {
      variant: {
        default: 'border-border',
        destructive: 'border-destructive/40',
        warning: 'border-warning/40',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

const ICONS = { default: Info, destructive: CircleAlert, warning: AlertTriangle } as const;

type AlertProps = React.ComponentProps<'div'> & VariantProps<typeof alertVariants> & {
  /** A button or link that fixes the problem, shown at the end of the row. */
  action?: React.ReactNode;
  /** Leave out the icon (for a very small notice). */
  plain?: boolean;
};

export function Alert({ className, variant, action, plain = false, children, ...props }: AlertProps) {
  const Icon = ICONS[variant ?? 'default'];
  return (
    <div
      data-slot="alert"
      // Only errors interrupt; warnings and notices are read in turn.
      role={variant === 'destructive' ? 'alert' : 'status'}
      className={cn(alertVariants({ variant }), className)}
      {...props}
    >
      {!plain && (
        <Icon aria-hidden className={cn('size-4 shrink-0', variant === 'destructive' ? 'text-destructive' : variant === 'warning' ? 'text-warning' : 'text-muted-foreground')} />
      )}
      <div className="min-w-0 flex-1 basis-56">
        {/* The colour and icon say how serious it is; this says it to screen readers too. */}
        {variant === 'destructive' && <span className="sr-only">Error: </span>}
        {variant === 'warning' && <span className="sr-only">Warning: </span>}
        {children}
      </div>
      {action && <div data-slot="alert-action" className="flex shrink-0 items-center gap-2">{action}</div>}
    </div>
  );
}

export function AlertTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="alert-title" className={cn('font-medium leading-snug', className)} {...props} />;
}

export function AlertDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="alert-description" className={cn('text-sm leading-relaxed text-muted-foreground', className)} {...props} />;
}

/** A section that could not load: what failed, and one button to try again. */
export function LoadError({ message, onRetry, className }: { message: React.ReactNode; onRetry: () => void; className?: string }) {
  return (
    <Alert variant="destructive" className={className} action={<Button size="sm" variant="outline" onClick={onRetry}>Try again</Button>}>
      {message}
    </Alert>
  );
}
