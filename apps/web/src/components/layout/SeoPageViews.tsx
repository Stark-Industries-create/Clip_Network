import React from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { ClosingBand, FaqList, PageHero, SectionHead } from '@/components/layout/PublicSections';
import { JsonLd } from '@/components/seo/JsonLd';
import { SiteWaitlist } from '@/components/site/SiteWaitlist';
import { appHref, hrefFor } from '@/lib/hosts';
import { faqPageJsonLd, SITE_NAME } from '@/lib/site-content';
import {
  breadcrumbJsonLd,
  guideJsonLd,
  landingJsonLd,
  pageTitle,
  splitInlineLinks,
  type Block,
  type Guide,
  type HubGroup,
  type LandingPage,
} from '@/lib/seo-content';

/**
 * The search landing pages (app/[topic]) and the guides (app/guides/[slug]), both rendered from lib/seo-content.ts.
 * The page opens with the answer in one paragraph, so search snippets and answer engines can quote it as is.
 */

export function Breadcrumbs({ trail }: { trail: { path: string; name: string }[] }) {
  const all = [{ path: '/', name: 'Home' }, ...trail];
  return (
    <nav aria-label="Breadcrumb" className="mx-auto max-w-[680px] px-4 pt-8 sm:box-content sm:px-6">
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

/**
 * A table in a page. When the first product column is Clip Network (a comparison), that column carries a lime rule
 * so it reads as ours without shouting; data tables (rates, categories) get no highlight. On phones each row
 * becomes a card, so nothing scrolls sideways.
 */
function CompareTable({ table }: { table: NonNullable<Block['table']> }) {
  const ours = table.columns[1] === SITE_NAME;
  return (
    <figure className="space-y-2 pt-2">
      {/* Phones: one card per row, each product's answer under its name, so nothing scrolls sideways. */}
      <div className="space-y-3 sm:hidden">
        {table.rows.map(([label, ...cells]) => (
          <section key={label} aria-label={label} className="rounded-md border border-border p-4">
            <h3 className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">{label}</h3>
            <dl className="mt-3 space-y-3 text-[15px] leading-relaxed">
              {cells.map((cell, i) => (
                <div key={i} className={ours && i === 0 ? 'border-l-2 border-l-primary pl-3' : 'pl-3.5'}>
                  <dt className="font-semibold text-foreground">{table.columns[i + 1]}</dt>
                  <dd className={!ours || i === 0 ? 'text-foreground/[0.86]' : 'text-muted-foreground'}><Rich text={cell} /></dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <div role="region" aria-label={table.caption} tabIndex={0}
        className="hidden overflow-x-auto rounded-md border border-border outline-none focus-visible:ring-2 focus-visible:ring-ring sm:block">
        <table className="w-full min-w-[560px] border-collapse text-left text-[15px]">
          <caption className="sr-only">{table.caption}</caption>
          <thead>
            <tr className="border-b border-border bg-muted/40">
              {table.columns.map((column, i) => (
                <th key={column || i} scope="col"
                  className={`px-4 py-3 font-mono text-[11px] uppercase tracking-wider ${ours && i === 1 ? 'border-l-2 border-l-primary text-foreground' : 'text-muted-foreground'}`}>
                  {column || <span className="sr-only">Compared</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map(([label, ...cells]) => (
              <tr key={label} className="border-b border-border last:border-b-0">
                <th scope="row" className="w-[28%] px-4 py-3 align-top font-medium leading-relaxed text-foreground">{label}</th>
                {cells.map((cell, i) => (
                  <td key={i} className={`px-4 py-3 align-top leading-relaxed ${ours && i === 0 ? 'border-l-2 border-l-primary text-foreground' : ours ? 'text-muted-foreground' : 'tabular-nums text-foreground/[0.86]'}`}><Rich text={cell} /></td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(table.note || table.sources?.length) && (
        <figcaption className="space-y-2 text-[13px] leading-relaxed text-muted-foreground">
          {table.note && <p>{table.note}</p>}
          {table.sources?.length ? (
            <ul className="flex flex-wrap gap-x-4 gap-y-2" aria-label="Comparison sources">
              {table.sources.map(({ href, label }) => (
                <li key={href}><a className="underline underline-offset-4 hover:text-foreground" href={href}>{label}</a></li>
              ))}
            </ul>
          ) : null}
        </figcaption>
      )}
    </figure>
  );
}

/**
 * Copy with inline links written as Markdown, `[anchor](/path)`. Site paths go through hrefFor so they stay on
 * the right host; external links are plain anchors.
 */
function Rich({ text }: { text: string }) {
  return (
    <>
      {splitInlineLinks(text).map((part, i) => {
        if (typeof part === 'string') return <React.Fragment key={i}>{part}</React.Fragment>;
        const cls = 'font-medium text-foreground underline decoration-primary/70 underline-offset-4 hover:decoration-primary';
        return part.href.startsWith('/')
          ? <Link key={i} href={hrefFor(part.href)} className={cls}>{part.label}</Link>
          : <a key={i} href={part.href} className={cls} rel="noopener">{part.label}</a>;
      })}
    </>
  );
}

/**
 * Long-form reading: one column of about 66 characters, 18 to 19px body text at 1.75 line height in near-white
 * (muted grey is for labels, not for paragraphs people read), sentence-case section headings instead of the
 * poster capitals the hero uses, and room between paragraphs.
 */
const PROSE = 'mx-auto w-full max-w-[680px]';
const BODY = 'text-[17px] leading-[1.75] text-foreground/[0.86] sm:text-[18.5px]';

export function Blocks({ blocks }: { blocks: Block[] }) {
  return (
    <div className="space-y-16 px-4 sm:px-6">
      {blocks.map((b) => (
        <section key={b.heading} className={`${PROSE} space-y-6 ${BODY}`}>
          <h2 className="text-balance pt-2 text-[26px] font-bold leading-tight tracking-tight text-foreground sm:text-[30px]">{b.heading}</h2>
          {b.paragraphs.map((p) => (
            <p key={p}><Rich text={p} /></p>
          ))}
          {b.figure && (
            <figure className="space-y-3 pt-1">
              <Image src={b.figure.src} alt={b.figure.alt} width={b.figure.width} height={b.figure.height}
                sizes="(min-width: 720px) 680px, 100vw" className="h-auto w-full rounded-md border border-border" />
              <figcaption className="font-mono text-[13px] leading-relaxed text-muted-foreground">{b.figure.caption}</figcaption>
            </figure>
          )}
          {b.bullets && (
            <ul className="space-y-3 pl-6 [list-style:square] marker:text-primary">
              {b.bullets.map((item) => <li key={item} className="pl-1.5"><Rich text={item} /></li>)}
            </ul>
          )}
          {b.ordered && (
            <ol className="space-y-3.5 pl-6 [list-style:decimal] marker:font-mono marker:text-[0.85em] marker:text-primary">
              {b.ordered.map((item) => <li key={item} className="pl-2"><Rich text={item} /></li>)}
            </ol>
          )}
          {b.table && <CompareTable table={b.table} />}
          {b.after?.map((p) => (
            <p key={p}><Rich text={p} /></p>
          ))}
          {b.cta && (
            <p className="pt-2">
              <Link href={appHref('/register')}
                className="inline-flex h-11 items-center gap-2 rounded-md bg-primary px-5 text-sm font-semibold text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
                {b.cta} <ArrowRight aria-hidden className="h-4 w-4" />
              </Link>
            </p>
          )}
        </section>
      ))}
    </div>
  );
}

export function Related({ paths }: { paths: string[] }) {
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

/**
 * A hub page's map of the pages under it, laid out like a broadcast rundown: one channel per group, each with
 * a mono channel number and its pages as plain rows. Every page under the hub is one click away.
 */
function HubMap({ groups }: { groups: HubGroup[] }) {
  return (
    <section aria-label="Pages and guides on stream clipping" className="mx-auto max-w-[1100px] px-4 pt-16 sm:px-6">
      <SectionHead code="00:02" label="Stream clipping hub" title="Everything on clipping streams." />
      <div className="mt-10 grid gap-px overflow-hidden rounded-md border border-border bg-border sm:grid-cols-2 lg:grid-cols-3">
        {groups.map((g, i) => (
          <nav key={g.label} aria-label={g.label} className="space-y-3 bg-background p-5">
            <div className="flex items-baseline gap-2.5">
              <span className="font-mono text-xs text-primary">CH {String(i + 1).padStart(2, '0')}</span>
              <h3 className="text-sm font-semibold">{g.label}</h3>
            </div>
            <ul className="divide-y divide-border/70">
              {g.paths.map((path) => (
                <li key={path}>
                  <Link href={hrefFor(path)}
                    className="group flex items-center justify-between gap-3 rounded-sm py-2.5 text-sm text-foreground/[0.86] outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                    <span className="underline decoration-transparent underline-offset-4 group-hover:decoration-primary">{pageTitle(path)}</span>
                    <ArrowRight aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary motion-reduce:transition-none" />
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
    </section>
  );
}

function HeroActions({ comparison, path }: { comparison?: boolean; path: string }) {
  // While the beta waitlist is on, the page's own email form replaces the sign-up button.
  const secondary = (
    <Link
      href={comparison ? '#comparison' : hrefFor('/product')}
      className="rounded-sm text-sm font-semibold text-foreground/85 underline underline-offset-4 outline-none [text-shadow:0_0_14px_hsl(var(--background)),0_0_4px_hsl(var(--background))] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      {comparison ? 'See the comparison' : 'See how it works'}
    </Link>
  );
  return (
    <div className="flex w-full flex-col items-center gap-4 pt-2">
      <SiteWaitlist source={path} className="mx-auto" fallback={<OpenSignup comparison={comparison} />} />
      {secondary}
    </div>
  );
}

function OpenSignup({ comparison }: { comparison?: boolean }) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-3">
      <Link
        href={appHref('/register')}
        className="inline-flex h-12 items-center gap-2 rounded-md bg-primary px-6 text-sm font-semibold text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        {comparison ? 'Try Clip Network free' : 'Start free'} <ArrowRight aria-hidden className="h-4 w-4" />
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
        <PageHero code="00:01" label={page.label} title={page.h1} extra={<HeroActions comparison={page.comparison} path={page.path} />}>
          {page.answer}
        </PageHero>
        <Breadcrumbs trail={trail} />
        {page.disclosure && (
          <p className="mx-auto max-w-[680px] px-4 pt-4 text-[13px] leading-relaxed text-muted-foreground sm:box-content sm:px-6">
            <span className="font-mono uppercase tracking-wider text-foreground">Disclosure</span>{' '}
            <Rich text={page.disclosure} />
          </p>
        )}

        {page.hub && <HubMap groups={page.hub} />}

        {page.comparison && (
          <div id="comparison" className="scroll-mt-24 pt-12">
            <Blocks blocks={page.blocks} />
          </div>
        )}
        <section className="mx-auto max-w-[1100px] px-4 py-16 sm:px-6">
          <SectionHead code={page.hub ? '00:03' : '00:02'} label={page.comparison ? 'Try it yourself' : 'How it works'}
            title={page.comparison ? 'Compare with your own recording' : 'Four steps.'} />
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

        {!page.comparison && <Blocks blocks={page.blocks} />}

        <section className="space-y-8 px-4 py-20 sm:px-6">
          <SectionHead code={page.hub ? '00:04' : '00:03'} label="Questions" title="Asked often." />
          <FaqList items={page.faqs} />
        </section>

        <div className="pb-20">
          <Related paths={page.related} />
        </div>
      </main>
      <ClosingBand title={<>Make your first clip <span className="italic">today.</span></>} secondary={{ href: hrefFor('/pricing'), label: 'See plans' }}
        waitlistSource={`${page.path}#end`}>
        Free plan, no card. Every clip waits for your approval until you say otherwise.
      </ClosingBand>
      <PublicFooter />
    </div>
  );
}

/** Minutes to read the guide at about 230 words a minute, never less than one. */
function readingMinutes(guide: Guide): number {
  const text = [guide.answer, ...guide.blocks.flatMap((b) => [
    b.heading, ...b.paragraphs, ...(b.bullets ?? []), ...(b.ordered ?? []), ...(b.after ?? []), ...(b.table?.rows.flat() ?? []),
  ])].join(' ');
  return Math.max(1, Math.round(text.split(/\s+/).length / 230));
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
          <div className="mx-auto max-w-[680px] space-y-5 px-4 sm:box-content sm:px-6">
            <p className="font-mono text-xs text-muted-foreground">
              By the Clip Network team<span aria-hidden> · </span>Updated <time dateTime={guide.updated}>{formatDate(guide.updated)}</time>
              <span aria-hidden> · </span>{readingMinutes(guide)} min read<span aria-hidden> · </span>
              <Link href={hrefFor('/about#how-we-write')} className="underline underline-offset-4 hover:text-foreground">How we write guides</Link>
            </p>
            <p className="text-[19px] leading-[1.7] text-foreground sm:text-[21px]">{guide.answer}</p>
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
