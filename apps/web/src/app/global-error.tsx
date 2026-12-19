'use client';

import './globals.css';
import { useEffect } from 'react';
import { reportClientError } from '@/lib/report-error';

/**
 * Shown when the root layout itself crashes. It replaces the whole page, so it renders its own
 * <html> and <body> and matches app/error.tsx.
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { reportClientError(error); }, [error]);
  return (
    <html lang="en" className="dark">
      <body>
        <main className="min-h-screen bg-background text-foreground flex items-center justify-center p-6">
          <div role="alert" className="max-w-sm text-center space-y-3">
            <h1 className="font-display text-2xl font-semibold">This page did not load</h1>
            <p className="text-sm text-muted-foreground">
              This page could not load. Try again; if it keeps happening, contact support.
            </p>
            <div className="flex justify-center gap-3 pt-2 text-sm">
              <button
                type="button"
                onClick={reset}
                className="rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground"
              >
                Try again
              </button>
              {/* Plain link: a full reload is the safest way out when the app shell itself failed. */}
              <a href="/support" className="rounded-md border border-border px-4 py-2">
                Contact support
              </a>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
