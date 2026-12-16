import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * A key cap shown inside a button or a help line. The border takes the text colour at low strength, so the same cap
 * reads on a lime button, an outline button and plain text without a colour of its own.
 */
export function Kbd({ children, className }: { children: React.ReactNode; className?: string }) {
  return <kbd className={cn('rounded-md border border-current/30 px-1.5 font-mono text-xs', className)}>{children}</kbd>;
}
