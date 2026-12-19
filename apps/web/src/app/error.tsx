'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { reportClientError } from '@/lib/report-error';
import { PosterTitle } from '@/components/brand/Poster';

/** Shown when a page crashes, instead of a blank screen. */
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { reportClientError(error); }, [error]);
  return (
    <main className="min-h-screen bg-background text-foreground flex items-center justify-center p-6">
      <div role="alert" className="max-w-sm text-center space-y-3">
        <PosterTitle text="This page did not load" className="text-[40px] sm:text-5xl" />
        <p className="text-sm text-muted-foreground">This page could not load. Try again; if it keeps happening, contact support.</p>
        <div className="flex justify-center gap-3 pt-2 text-sm">
          <button type="button" onClick={reset} className="rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground">Try again</button>
          <Link href="/support" className="rounded-md border border-border px-4 py-2">Contact support</Link>
        </div>
      </div>
    </main>
  );
}
