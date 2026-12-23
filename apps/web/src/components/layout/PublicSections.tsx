import React from 'react';
import { ChevronDown } from 'lucide-react';
import { PasteBox } from '@/components/home/PasteBox';
import { PosterTitle, Timecode } from '@/components/brand/Poster';

/**
 * Building blocks for the public pages after the landing page, in its identity: a centred poster headline on the
 * plain page, question lists, and the lime closing band with the paste box.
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
    <section className="border-b border-border">
      <div className="mx-auto flex max-w-4xl flex-col items-center space-y-5 px-4 py-12 text-center sm:px-6 lg:py-16">
        <Timecode code={code} label={label} />
        <PosterTitle text={title} className="text-[40px] text-balance sm:text-6xl lg:text-7xl" />
        {children && (
          <p className="max-w-xl text-lg leading-relaxed text-muted-foreground">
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

/** The closing band on every public page: solid lime, black poster type, the paste box as the one action. */
export function ClosingBand({ title, children, source }: {
  title: React.ReactNode;
  children?: React.ReactNode;
  /** The page, reported with a waitlist sign-up while the waitlist is on. */
  source: string;
}) {
  return (
    <section className="bg-primary text-primary-foreground">
      <div className="mx-auto flex max-w-[1200px] flex-col items-center gap-6 px-4 py-16 text-center sm:px-6 lg:py-24">
        <h2 className="font-poster max-w-4xl text-5xl text-balance sm:text-6xl lg:text-7xl">{title}</h2>
        {children && <p className="max-w-lg text-lg text-black/75">{children}</p>}
        <PasteBox source={source} tone="lime" />
      </div>
    </section>
  );
}
