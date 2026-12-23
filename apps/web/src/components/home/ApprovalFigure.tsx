import React from 'react';
import { Check, X } from 'lucide-react';

const CHECKS = ['Covers your required topics', 'No banned words or clickbait', 'No added logos'];

/** One clip as it waits in the Approval queue: its checks, then the decision. A picture, not a working form. */
export function ApprovalFigure() {
  return (
    <div role="img" aria-label="A clip waiting for approval. It covers the required topics, has no banned words or clickbait and no added logos, with buttons to reject or approve it."
      className="mx-auto flex w-full max-w-[520px] items-stretch gap-5 rounded-lg border border-border bg-card p-4 sm:gap-6 sm:p-5">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/media/posted/double-coverage-3.jpg" alt="" loading="lazy" decoding="async" className="aspect-[9/16] w-[38%] max-w-[180px] shrink-0 rounded-md object-cover" />
      <div className="flex min-w-0 flex-1 flex-col justify-between gap-5 py-1">
        <div className="space-y-4">
          <p className="text-sm font-semibold">Waiting for you</p>
          <ul className="space-y-3 text-sm text-muted-foreground">
            {CHECKS.map((c) => <li key={c} className="flex items-start gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-foreground" aria-hidden />{c}</li>)}
          </ul>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <span className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md border border-border text-sm font-medium"><X className="h-4 w-4" aria-hidden />Reject</span>
          <span className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md bg-foreground text-sm font-medium text-background"><Check className="h-4 w-4" aria-hidden />Approve</span>
        </div>
      </div>
    </div>
  );
}
