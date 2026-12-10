import * as React from 'react';
import { ChevronDown } from 'lucide-react';
import { SectionTitle } from '@/components/ui/section';
import { cn } from '@/lib/utils';

/**
 * A Panel that starts closed: the same box and 14px header as `Panel` (components/ui/section.tsx), with the
 * header as the disclosure toggle. For reference material on settings pages (what each role can do, how to
 * use a key) that most people never open.
 */
export function DisclosurePanel({ title, open, className, children }: {
  title: React.ReactNode;
  open?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <details className={cn('group overflow-hidden rounded-lg border border-border bg-card/60', className)} open={open}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-3 transition-colors duration-150 ease-out motion-reduce:transition-none hover:bg-card focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <SectionTitle title={title} className="text-sm" />
        <ChevronDown aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-150 ease-out motion-reduce:transition-none group-open:rotate-180" />
      </summary>
      <div className="border-t border-border p-5">{children}</div>
    </details>
  );
}
