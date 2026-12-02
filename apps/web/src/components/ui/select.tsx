import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * Dropdown built on the native <select>: keyboard, screen reader and mobile pickers work as the platform
 * expects, styled to match Input (same height, border, radius and focus ring) with a chevron.
 */
export const Select = React.forwardRef<HTMLSelectElement, Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'size'> & { size?: 'sm' | 'md' }>(
  ({ className, size = 'md', ...props }, ref) => (
    <select
      ref={ref}
      className={cn(
        'cn-select w-full rounded-lg border border-input bg-background pl-3 pr-9 text-sm text-foreground shadow-sm transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'h-8 text-xs' : 'h-9',
        className,
      )}
      {...props}
    />
  ),
);
Select.displayName = 'Select';
