import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

/** Detailed controls folded away under a "Fine-tune" heading; closed each time it appears. */
export function FineTune({ label = 'Fine-tune', children }: { label?: string; children: ReactNode }) {
  return (
    <details className="group rounded-md border border-border">
      <summary className="flex cursor-pointer list-none items-center justify-between rounded-md px-2 py-1.5 font-mono text-[11px] uppercase tracking-wide text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        {label}
        <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="space-y-4 border-t border-border p-2">{children}</div>
    </details>
  );
}
