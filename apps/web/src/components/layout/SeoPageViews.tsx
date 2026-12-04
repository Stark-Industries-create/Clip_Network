import React from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { ClosingBand, FaqList, PageHero, SectionHead } from '@/components/layout/PublicSections';
import { JsonLd } from '@/components/seo/JsonLd';
import { appHref, hrefFor } from '@/lib/hosts';
import { faqPageJsonLd } from '@/lib/site-content';
import {
  breadcrumbJsonLd,
  guideJsonLd,
  landingJsonLd,
  pageTitle,
  type Block,
  type Guide,
  type LandingPage,
} from '@/lib/seo-content';

/**
 * The search landing pages (app/[topic]) and the guides (app/guides/[slug]), both rendered from lib/seo-content.ts.
 * The page opens with the answer in one paragraph, so search snippets and answer engines can quote it as is.
 */

function Breadcrumbs({ trail }: { trail: { path: string; name: string }[] }) {
  const all = [{ path: '/', name: 'Home' }, ...trail];
  return (
    <nav aria-label="Breadcrumb" className="mx-auto max-w-3xl px-4 pt-8 sm:px-6">
      <ol className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
        {all.map((item, i) => (
          <li key={item.path} className="flex items-center gap-1.5">
            {i > 0 && <span aria-hidden>/</span>}
            {i === all.length - 1 ? (
              <span aria-current="page" className="text-foreground">{item.name}</span>
            ) : (
              <Link href={hrefFor(item.path)} className="hover:text-foreground">{item.name}</Link>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function Blocks({ blocks }: { blocks: Block[] }) {
  return (
    <div className="mx-auto max-w-3xl space-y-12 px-4 sm:px-6">
      {blocks.map((b) => (
        <section key={b.heading} className="space-y-3 text-[15px] leading-relaxed">
          <h2 className="font-poster text-3xl text-balance">{b.heading}</h2>
          {b.paragraphs.map((p) => (
            <p key={p} className="text-muted-foreground">{p}</p>
          ))}
          {b.bullets && (
            <ul className="space-y-1.5 pl-5 text-muted-foreground [list-style:square] marker:text-primary">
              {b.bullets.map((item) => <li key={item}>{item}</li>)}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

function Related({ paths }: { paths: string[] }) {
  return (
    <section aria-labelledby="related-heading" className="mx-auto max-w-3xl px-4 sm:px-6">
      <h2 id="related-heading" className="mb-4 font-mono text-xs uppercase tracking-wider text-muted-foreground">Read next</h2>
      <ul className="grid gap-3 sm:grid-cols-2">
        {paths.map((path) => (
          <li key={path}>
            <Link
              href={hrefFor(path)}
              className="group flex h-full items-center justify-between gap-3 rounded-md border border-border px-4 py-3.5 text-sm font-medium outline-none transition-colors hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring"
            >
              {pageTitle(path)}
              <ArrowRight aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary motion-reduce:transition-none" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function HeroActions() {
  return (
    <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
      <Link
        href={appHref('/register')}
        className="inline-flex h-12 items-center gap-2 rounded-md bg-primary px-6 text-sm font-semibold text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        Start free <ArrowRight aria-hidden className="h-4 w-4" />
      </Link>
      <Link
        href={hrefFor('/product')}
        className="inline-flex h-12 items-center rounded-md border border-border px-6 text-sm font-semibold outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
      >
        See how it works
      </Link>
    </div>
  );
}

export function LandingView({ page }: { page: LandingPage }) {
  const trail = [{ path: page.path, name: page.h1 }];
  return (
    <div className="min-h-screen bg-background text-foreground">
      <JsonLd data={landingJsonLd(page)} />
      <JsonLd data={breadcrumbJsonLd(trail)} />
      <JsonLd data={faqPageJsonLd(page.faqs)} />
      <PublicNavbar />
      <main>
        <PageHero code="00:01" label={page.label} title={page.h1} extra={<HeroActions />}>
          {page.answer}
        </PageHero>
        <Breadcrumbs trail={trail} />

        <section className="mx-auto max-w-[1100px] px-4 py-16 sm:px-6">
          <SectionHead code="00:02" label="How it works" title="Four steps." />
          <ol className="mt-10 grid gap-px overflow-hidden rounded-md border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
            {page.steps.map((s, i) => (
              <li key={s.name} className="space-y-2 bg-background p-5">
                <div className="font-mono text-xs text-primary">{String(i + 1).padStart(2, '0')}</div>
                <h3 className="text-sm font-semibold">{s.name}</h3>
                <p className="text-sm leading-relaxed text-muted-foreground">{s.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <Blocks blocks={page.blocks} />

        <section className="space-y-8 px-4 py-20 sm:px-6">
          <SectionHead code="00:03" label="Questions" title="Asked often." />
          <FaqList items={page.faqs} />
        </section>

        <div className="pb-20">
          <Related paths={page.related} />
        </div>
      </main>
      <ClosingBand title={<>Make your first clip <span className="italic">today.</span></>} secondary={{ href: hrefFor('/pricing'), label: 'See plans' }}>
        Free plan, no card. Every clip waits for your approval until you say otherwise.
      </ClosingBand>
      <PublicFooter />
    </div>
  );
}

function formatDate(iso: string) {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

export function GuideView({ guide }: { guide: Guide }) {
  const trail = [
    { path: '/guides', name: 'Guides' },
    { path: `/guides/${guide.slug}`, name: guide.h1 },
  ];
  return (
    <div className="min-h-screen bg-background text-foreground">
      <JsonLd data={guideJsonLd(guide)} />
      <JsonLd data={breadcrumbJsonLd(trail)} />
      <JsonLd data={faqPageJsonLd(guide.faqs)} />
      <PublicNavbar />
      <main>
        <PageHero code="00:01" label="Guide" title={guide.h1} />
        <Breadcrumbs trail={trail} />
        <article className="pb-4 pt-10">
          <div className="mx-auto max-w-3xl space-y-3 px-4 sm:px-6">
            <p className="text-lg leading-relaxed text-foreground">{guide.answer}</p>
            <p className="font-mono text-[11px] text-muted-foreground">
              Updated <time dateTime={guide.updated}>{formatDate(guide.updated)}</time>
            </p>
          </div>
          <div className="pt-12">
            <Blocks blocks={guide.blocks} />
          </div>
        </article>

        <section className="space-y-8 px-4 py-20 sm:px-6">
          <SectionHead code="00:02" label="Questions" title="Short answers." />
          <FaqList items={guide.faqs} />
        </section>

        <div className="pb-20">
          <Related paths={guide.related} />
        </div>
      </main>
      <ClosingBand title={<>Clip it, check it, <span className="italic">post it.</span></>} secondary={{ href: hrefFor('/product'), label: 'See how it works' }}>
        Clip Network does these steps for Twitch, YouTube and Kick streams.
      </ClosingBand>
      <PublicFooter />
    </div>
  );
}
