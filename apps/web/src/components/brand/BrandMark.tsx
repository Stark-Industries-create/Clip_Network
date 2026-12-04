import React from 'react';
import { cn } from '@/lib/utils';

/**
 * The Clip Network mark: the black logo on a lime tile, the same in light and dark themes. Decorative next to
 * the "Clip Network" wordmark, so it carries no alt text. Source art: public/brand (mark-black.png, 256 px).
 */
export function BrandMark({ size = 32, className }: { size?: 28 | 32; className?: string }) {
  const inner = Math.round(size * 0.72);
  return (
    <span
      aria-hidden
      className={cn('flex shrink-0 items-center justify-center rounded-md bg-primary', className)}
      style={{ width: size, height: size }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- a 5 KB static PNG; next/image adds nothing here */}
      <img src="/brand/mark-black.png" alt="" width={inner} height={inner} decoding="async" />
    </span>
  );
}
