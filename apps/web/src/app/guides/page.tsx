import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { ClosingBand, PageHero } from '@/components/layout/PublicSections';
import { JsonLd } from '@/components/seo/JsonLd';
import { hrefFor } from '@/lib/hosts';
import { breadcrumbJsonLd, GUIDES } from '@/lib/seo-content';
import { SITE_NAME, siteUrl } from '@/lib/site-content';

const TITLE = 'Stream clipping guides';
const DESCRIPTION = 'Plain guides to stream clipping: clipping YouTube videos, Twitch VODs and Kick streams, Shorts sizes, approval workflows, campaign rules and clipping websites that pay.';

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: '/guides' },
  openGraph: { type: 'website', siteName: SITE_NAME, locale: 'en_US', url: '/guides', title: TITLE, description: DESCRIPTION },
  twitter: { card: 'summary_large_image', title: TITLE, description: DESCRIPTION },
};

export default function GuidesPage() {
  const url = siteUrl();
  const list = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    itemListElement: GUIDES.map((g, i) => ({ '@type': 'ListItem', position: i + 1, url: `${url}/guides/${g.slug}`, name: g.title })),
  };
  return (
    <div className="min-h-screen bg-background text-foreground">
      <JsonLd data={breadcrumbJsonLd([{ path: '/guides', name: 'Guides' }])} />
      <JsonLd data={list} />
      <PublicNavbar />
      <main>
        <PageHero code="00:01" label="Guides" title="Clipping, explained.">
          How stream clipping works, how agencies and campaigns run it, and how to do it well.
        </PageHero>
        <ul className="mx-auto grid max-w-[1100px] gap-4 px-4 py-16 sm:px-6 md:grid-cols-2">
          {GUIDES.map((g) => (
            <li key={g.slug}>
              <Link
                href={hrefFor(`/guides/${g.slug}`)}
                className="group flex h-full flex-col gap-3 rounded-md border border-border p-6 outline-none transition-colors hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring"
              >
                <h2 className="font-poster text-3xl text-balance">{g.h1}</h2>
                <p className="flex-1 text-sm leading-relaxed text-muted-foreground">{g.description}</p>
                <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary">
                  Read the guide <ArrowRight aria-hidden className="h-4 w-4 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </main>
      <ClosingBand title={<>Make your first clip <span className="italic">today.</span></>} secondary={{ href: hrefFor('/product'), label: 'See how it works' }}>
        Free plan, no card. Every clip waits for your approval until you say otherwise.
      </ClosingBand>
      <PublicFooter />
    </div>
  );
}
