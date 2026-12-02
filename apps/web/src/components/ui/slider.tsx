import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * A native range input drawn in the theme: thin track filled up to the thumb, round lime thumb, focus ring.
 * The filled part follows the value through the `--fill` custom property.
 */
export const Slider = React.forwardRef<HTMLInputElement, Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>>(
  ({ className, style, min = 0, max = 100, value, defaultValue, ...props }, ref) => {
    const current = Number(value ?? defaultValue ?? min);
    const lo = Number(min);
    const hi = Number(max);
    const fill = hi > lo ? Math.min(100, Math.max(0, ((current - lo) / (hi - lo)) * 100)) : 0;
    return (
      <input
        ref={ref}
        type="range"
        min={min}
        max={max}
        value={value}
        defaultValue={defaultValue}
        className={cn('cn-slider w-full', className)}
        style={{ ...style, ['--fill' as string]: `${fill}%` }}
        {...props}
      />
    );
  },
);
Slider.displayName = 'Slider';
