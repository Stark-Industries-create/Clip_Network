import React from 'react';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { PosterTitle } from '@/components/brand/Poster';
import { HeroClipWall, MotionToggle } from '@/components/home/HeroClip';

/** Contact for legal and privacy requests. Set NEXT_PUBLIC_LEGAL_EMAIL before launch. */
export const LEGAL_EMAIL = process.env.NEXT_PUBLIC_LEGAL_EMAIL || 'support@clipnetwork.io';
export const LEGAL_UPDATED = '6 December 2026';

export function LegalPage({ title, updated = LEGAL_UPDATED, children }: { title: string; updated?: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <PublicNavbar />
      {/* The same clip-wall hero as every other public page; the text below stays plain for reading. */}
      <section className="relative overflow-hidden border-b border-border">
        <HeroClipWall variant="page" />
        <MotionToggle className="absolute bottom-3 left-3 z-10 sm:bottom-4 sm:left-4" />
        <div className="relative mx-auto flex max-w-4xl flex-col items-center space-y-3 px-4 py-16 text-center sm:px-6 lg:py-20">
          <PosterTitle text={title} className="text-[40px] text-balance sm:text-6xl" />
          <p className="font-mono text-xs text-foreground/90 [text-shadow:0_0_14px_hsl(var(--background)),0_0_4px_hsl(var(--background))] dark:text-muted-foreground dark:[text-shadow:none]">Last updated {updated}</p>
        </div>
      </section>
      <main className="mx-auto max-w-[760px] px-4 py-12 sm:px-6">
        <div className="space-y-6 text-sm leading-relaxed text-muted-foreground [&_h2]:mt-8 [&_h2]:font-display [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-foreground [&_ul]:list-disc [&_ul]:space-y-1.5 [&_ul]:pl-5 [&_a]:text-primary [&_a]:underline">
          {children}
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
