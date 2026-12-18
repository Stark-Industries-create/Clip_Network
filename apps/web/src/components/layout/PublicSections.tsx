import React from 'react';
import Link from 'next/link';
import { ArrowRight, ChevronDown } from 'lucide-react';
import { HeroClipWall, MotionToggle } from '@/components/home/HeroClip';
import { PosterTitle, Timecode } from '@/components/brand/Poster';
import { SiteWaitlist } from '@/components/site/SiteWaitlist';
import { appHref } from '@/lib/hosts';

/**
 * Building blocks for the public pages after the landing page, in its identity: a centred poster headline over
 * the softened clip wall, plain question lists, and the lime closing band.
 */

export function PageHero({
  code,
  label,
  title,
  children,
  extra,
}: {
  code: string;
  label: string;
  title: string;
  /** The line under the headline. */
  children?: React.ReactNode;
  /** Anything under the line: chips, buttons. */
  extra?: React.ReactNode;
}) {
  return (
    <section className="relative overflow-hidden border-b border-border">
      <HeroClipWall variant="page" />
      <MotionToggle className="absolute bottom-3 left-3 z-10 sm:bottom-4 sm:left-4" />
      <div className="relative mx-auto flex max-w-4xl flex-col items-center space-y-5 px-4 py-20 text-center sm:px-6 lg:py-28">
        <Timecode code={code} label={label} />
        <PosterTitle text={title} className="text-[44px] text-balance sm:text-[68px] lg:text-[84px]" />
        {/* Same treatment as the home hero's line, so it reads over the moving clips. */}
        {children && (
          <p className="max-w-xl text-base font-medium leading-relaxed text-foreground/85 [text-shadow:0_0_14px_hsl(var(--background)),0_0_4px_hsl(var(--background))] dark:font-normal dark:[text-shadow:none]">
            {children}
          </p>
        )}
        {extra}
      </div>
    </section>
  );
}

/** A centred section heading: timecode, poster line, optional sentence. */
export function SectionHead({ code, label, title, children }: { code: string; label: string; title: string; children?: React.ReactNode }) {
  return (
    <div className="mx-auto flex max-w-3xl flex-col items-center space-y-3 text-center">
      <Timecode code={code} label={label} />
      <PosterTitle as="h2" text={title} className="text-4xl text-balance sm:text-5xl" />
      {children && <p className="max-w-xl text-sm leading-relaxed text-muted-foreground">{children}</p>}
    </div>
  );
}

/** Questions as native disclosure rows: keyboard and screen-reader friendly with no script. */
export function FaqList({ items }: { items: { q: string; a: string }[] }) {
  return (
    <div className="mx-auto max-w-3xl divide-y divide-border border-y border-border">
      {items.map((item) => (
        <details key={item.q} className="group py-4">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-sm text-left text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            {item.q}
            <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none" />
          </summary>
          <p className="mt-2.5 pr-8 text-sm leading-relaxed text-muted-foreground">{item.a}</p>
        </details>
      ))}
    </div>
  );
}

/** The landing page's closing band: solid lime, black poster type, one main action. */
export function ClosingBand({
  title,
  children,
  action = { href: appHref('/register'), label: 'Start free' },
  secondary,
  waitlistSource,
}: {
  title: React.ReactNode;
  children?: React.ReactNode;
  action?: { href: string; label: string };
  secondary?: { href: string; label: string };
  /** Show the beta email form (reporting this page) instead of the action while the waitlist is on. */
  waitlistSource?: string;
}) {
  const buttons = (
    <div className="flex flex-wrap items-center justify-center gap-3">
      <Link
        href={action.href}
        className="inline-flex h-12 items-center gap-2 rounded-md bg-black px-6 text-sm font-semibold text-[hsl(75_95%_52%)] outline-none transition-colors hover:bg-black/85 focus-visible:ring-2 focus-visible:ring-black focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(75_95%_50%)]"
      >
        {action.label} <ArrowRight className="h-4 w-4" />
      </Link>
      {secondary && (
        <Link href={secondary.href} className="inline-flex h-12 items-center rounded-md border border-black/25 px-6 text-sm font-semibold text-black outline-none hover:bg-black/5 focus-visible:ring-2 focus-visible:ring-black">
          {secondary.label}
        </Link>
      )}
    </div>
  );
  return (
    <section className="bg-primary text-primary-foreground">
      <div className="mx-auto max-w-[1280px] space-y-6 px-4 py-20 text-center sm:px-6 lg:py-24">
        <h2 className="font-poster mx-auto max-w-4xl text-5xl text-balance sm:text-6xl lg:text-7xl">{title}</h2>
        {children && <p className="mx-auto max-w-lg text-base text-black/75">{children}</p>}
        {waitlistSource
          ? <SiteWaitlist source={waitlistSource} tone="lime" className="mx-auto" fallback={buttons} />
          : buttons}
      </div>
    </section>
  );
}
