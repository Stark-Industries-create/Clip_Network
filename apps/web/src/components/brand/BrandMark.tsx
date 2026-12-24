import React from 'react';
import { cn } from '@/lib/utils';

/** The four pieces of the logo, traced from public/brand/logo-512.png, and where each sits in the cut row. */
const PIECES = [
  { d: 'M93.0 240.5A13.6 13.6 0 0 1 101.3 228.0L194.7 188.0A3.2 3.2 0 0 1 199.2 190.9L199.2 360.2A8.2 8.2 0 0 1 194.2 367.8L104.5 405.5A8.3 8.3 0 0 1 93.0 397.9Z', x: -58, y: -42 },
  { d: 'M166.9 153.8A12.8 12.8 0 0 1 175.5 141.7L316.6 92.2A8.1 8.1 0 0 1 327.4 99.8L327.4 239.0A4.7 4.7 0 0 1 320.1 242.8L212.3 169.9A11.7 11.7 0 0 0 201.3 168.8L171.2 181.3A3.1 3.1 0 0 1 166.9 178.5Z', x: -41, y: 88 },
  { d: 'M214.8 259.3A5.9 5.9 0 0 1 223.9 254.4L339.6 330.6A10.0 10.0 0 0 1 339.5 347.5L225.7 419.1A7.1 7.1 0 0 1 214.8 413.1Z', x: 52, y: -81 },
  { d: 'M341.3 175.5A7.4 7.4 0 0 1 345.6 168.8L403.7 142.5A10.1 10.1 0 0 1 418.0 151.7L418.0 267.8A17.8 17.8 0 0 1 408.0 283.8L345.9 313.9A3.2 3.2 0 0 1 341.3 311.0Z', x: 54, y: 30 },
];

/**
 * The Clip Network mark: the black logo on a lime tile, the same in light and dark themes. Decorative next to
 * the "Clip Network" wordmark, so it is hidden from screen readers.
 *
 * `motion` moves the pieces the way the product works, one long strip cut into clips (`.cn-mark` in globals.css):
 * `once` joins them when the page opens, `hover` cuts and rejoins them under the pointer of the link around it,
 * `loop` repeats while something loads. Without it, and for people who ask for reduced motion, it stays still.
 */
export function BrandMark({ size = 32, motion, className }: {
  size?: 28 | 32 | 48; motion?: 'once' | 'hover' | 'loop'; className?: string;
}) {
  const inner = Math.round(size * 0.72);
  return (
    <span
      aria-hidden
      className={cn('flex shrink-0 items-center justify-center overflow-hidden rounded-md bg-primary', className)}
      style={{ width: size, height: size }}
    >
      <svg viewBox="92 90 328 328" width={inner} height={inner} fill="#000" overflow="visible" className={motion && `cn-mark cn-mark-${motion}`}>
        {PIECES.map((piece) => (
          <path key={piece.x} d={piece.d} style={motion && { '--cut-x': `${piece.x}px`, '--cut-y': `${piece.y}px` } as React.CSSProperties} />
        ))}
      </svg>
    </span>
  );
}

/** What a whole screen shows while it waits: the logo being cut and joined, and what is loading. */
export function BrandLoader({ label }: { label: string }) {
  return (
    <div role="status" className="cn-appear cn-appear-late flex flex-col items-center gap-4 text-sm text-muted-foreground">
      <BrandMark size={48} motion="loop" className="rounded-lg" />
      {label}
    </div>
  );
}
