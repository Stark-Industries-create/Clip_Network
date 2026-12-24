import React from 'react';
import Link from 'next/link';
import { BrandMark } from '@/components/brand/BrandMark';
import { hrefFor } from '@/lib/hosts';

/** The log-in and sign-up frame: one centred card on the plain page, so the form is the only thing to read. */
export function AuthFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="flex items-center justify-between px-5 py-5 sm:px-10">
        <Link href={hrefFor('/')} className="flex items-center gap-2.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <BrandMark size={32} motion="once" />
          <span className="font-display text-base font-semibold">Clip Network</span>
        </Link>
      </header>

      <main className="flex flex-1 flex-col items-center justify-center px-4 pb-10">
        <div className="w-full max-w-[440px] rounded-lg border border-border bg-card p-6 sm:p-8">
          {children}
        </div>
      </main>

      <footer className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1 px-4 pb-6 text-[11px] text-muted-foreground">
        <span>© {new Date().getFullYear()} Clip Network</span>
        <Link href={hrefFor('/terms')} className="hover:text-foreground">Terms</Link>
        <Link href={hrefFor('/privacy')} className="hover:text-foreground">Privacy</Link>
        <Link href={hrefFor('/refunds')} className="hover:text-foreground">Refunds</Link>
        <Link href={hrefFor('/pricing')} className="hover:text-foreground">Pricing</Link>
      </footer>
    </div>
  );
}
