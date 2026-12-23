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

/** The guides by what the reader came to do. One that is not listed here yet goes under "More". */
const GROUPS: { title: string; slugs: string[] }[] = [
  { title: 'Make clips', slugs: ['what-is-stream-clipping', 'how-to-clip-a-youtube-video', 'twitch-vod-to-tiktok', 'twitch-clip-to-mp4', 'how-to-clip-kick-streams-for-tiktok', 'youtube-shorts-size'] },
  { title: 'Get paid to clip', slugs: ['how-to-start-clipping-for-free', 'how-to-make-money-clipping', 'clipping-pay-rates', 'clipping-websites-that-pay', 'whop-clipping-campaigns', 'vyro-clipping'] },
  { title: 'Run an agency', slugs: ['what-is-a-clipping-agency', 'how-to-start-a-clipping-agency', 'clip-approval-workflow', 'clipping-campaign-rules-checklist'] },
];

function guideGroups() {
  const grouped = new Set(GROUPS.flatMap((g) => g.slugs));
  return [
    ...GROUPS.map((g) => ({ title: g.title, guides: g.slugs.flatMap((slug) => GUIDES.filter((guide) => guide.slug === slug)) })),
    { title: 'More', guides: GUIDES.filter((guide) => !grouped.has(guide.slug)) },
  ].filter((g) => g.guides.length > 0);
}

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
        <div className="mx-auto max-w-[1100px] space-y-16 px-4 py-16 sm:px-6">
          {guideGroups().map((group) => (
            <section key={group.title} className="grid gap-4 lg:grid-cols-[260px_1fr] lg:gap-12">
              <h2 className="font-poster text-3xl text-balance">{group.title}</h2>
              <ul className="divide-y divide-border border-y border-border">
                {group.guides.map((g) => (
                  <li key={g.slug}>
                    <Link href={hrefFor(`/guides/${g.slug}`)}
                      className="group flex items-start justify-between gap-6 rounded-sm py-5 outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <span className="space-y-1">
                        <span className="block text-lg font-semibold underline decoration-transparent underline-offset-4 group-hover:decoration-foreground">{g.h1}</span>
                        <span className="block max-w-2xl text-sm leading-relaxed text-muted-foreground">{g.description}</span>
                      </span>
                      <ArrowRight aria-hidden className="mt-1.5 h-4 w-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </main>
      <ClosingBand title={<>Make your first clip <span className="italic">today.</span></>} source="/guides#end">
        Every clip waits for your approval until you say otherwise.
      </ClosingBand>
      <PublicFooter />
    </div>
  );
}
