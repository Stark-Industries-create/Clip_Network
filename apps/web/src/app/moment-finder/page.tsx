import type { Metadata } from 'next';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { ClosingBand, FaqList, PageHero, SectionHead } from '@/components/layout/PublicSections';
import { Breadcrumbs, Related } from '@/components/layout/SeoPageViews';
import { JsonLd } from '@/components/seo/JsonLd';
import { MomentFinder } from '@/components/site/MomentFinder';
import { hrefFor } from '@/lib/hosts';
import { breadcrumbJsonLd } from '@/lib/seo-content';
import { docTitle, faqPageJsonLd, SITE_NAME, siteUrl } from '@/lib/site-content';

const PATH = '/moment-finder';
const TITLE = 'Stream moment finder: the best moments in a replay, free';
const DESCRIPTION = 'Paste a YouTube stream or video link and see its three strongest moments with timestamps, read from its captions. Free, no sign-up.';

export const metadata: Metadata = {
  title: docTitle(TITLE),
  description: DESCRIPTION,
  alternates: { canonical: PATH },
  openGraph: { type: 'website', siteName: SITE_NAME, locale: 'en_US', url: PATH, title: TITLE, description: DESCRIPTION },
  twitter: { card: 'summary_large_image', title: TITLE, description: DESCRIPTION },
};

const FAQS = [
  { q: 'How are the moments picked?', a: 'From what is said: the video’s captions are split into sentences, and the lines with the strongest hooks are ranked first. In a workspace, chat bursts, loud reactions and what viewers replay count too.' },
  { q: 'Why only YouTube here?', a: 'YouTube publishes captions, so a video can be read in seconds without an account. Twitch and Kick replays have none, so they are transcribed from the audio, which runs in a workspace.' },
  { q: 'Is it free?', a: 'Yes, up to five checks a day without an account. Nothing is saved to an account, and the link is only used to read the captions.' },
  { q: 'Can it make the clips too?', a: 'In Clip Network, yes: every moment it finds is cut to vertical, captioned and can be posted for you.' },
];

function finderJsonLd() {
  const url = siteUrl();
  return {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: 'Stream moment finder',
    description: DESCRIPTION,
    url: `${url}${PATH}`,
    applicationCategory: 'MultimediaApplication',
    operatingSystem: 'Any',
    isAccessibleForFree: true,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    publisher: { '@type': 'Organization', name: SITE_NAME, url },
  };
}

export default function MomentFinderPage() {
  const trail = [{ path: PATH, name: 'Stream moment finder' }];
  return (
    <div className="min-h-screen bg-background text-foreground">
      <JsonLd data={finderJsonLd()} />
      <JsonLd data={breadcrumbJsonLd(trail)} />
      <JsonLd data={faqPageJsonLd(FAQS)} />
      <PublicNavbar />
      <main>
        <PageHero code="00:01" label="Free tool" title="Stream moment finder">
          Paste a YouTube stream or video and see its three strongest moments, with timestamps. No sign-up.
        </PageHero>
        <Breadcrumbs trail={trail} />
        <section aria-label="Moment finder" className="px-4 pt-10 sm:px-6">
          <MomentFinder />
        </section>
        <section className="space-y-8 px-4 py-20 sm:px-6">
          <SectionHead code="00:02" label="Questions" title="Short answers." />
          <FaqList items={FAQS} />
        </section>
        <div className="pb-20">
          <Related paths={['/auto-clipper', '/free-clipping-tool', '/opus-clip-alternative', '/clipping-pay-calculator']} />
        </div>
      </main>
      <ClosingBand title={<>Every moment, <span className="italic">clipped.</span></>} secondary={{ href: hrefFor('/product'), label: 'See how it works' }}
        waitlistSource={`${PATH}#end`}>
        Clip Network finds the moments in your Twitch, YouTube and Kick streams, captions them and posts them for you.
      </ClosingBand>
      <PublicFooter />
    </div>
  );
}
