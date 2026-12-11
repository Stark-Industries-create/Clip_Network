import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-[5px] border px-2 py-0.5 text-xs font-medium transition-colors',
  {
    variants: {
      variant: {
        /** A plain label: white type on a raised surface. Lime is for actions, not labels. */
        default: 'border-border bg-secondary text-foreground',
        /** The one thing that is live or current right now ("Current plan"): the lime on-air colour. */
        live: 'border-primary/50 bg-primary/10 text-primary',
        /** Solid lime, for the public pages (pricing, landing), where lime runs in bands. */
        lime: 'border-transparent bg-primary text-primary-foreground',
        secondary: 'border-transparent bg-secondary text-secondary-foreground',
        outline: 'border-border text-foreground',
        success: 'border-success/40 bg-success/10 text-success',
        warning: 'border-warning/40 bg-warning/10 text-warning',
        destructive: 'border-destructive/40 bg-destructive/10 text-destructive',
        ai: 'border-primary/40 bg-accent text-accent-foreground',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}
