import * as React from 'react';
import { cn } from '@/lib/utils';

/** A native checkbox drawn in the theme: rounded box, lime when ticked, focus ring. */
export const Checkbox = React.forwardRef<HTMLInputElement, Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>>(
  ({ className, ...props }, ref) => (
    <input ref={ref} type="checkbox" className={cn('cn-checkbox', className)} {...props} />
  ),
);
Checkbox.displayName = 'Checkbox';
