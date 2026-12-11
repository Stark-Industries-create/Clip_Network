import type { Metadata } from 'next';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { ClosingBand, FaqList, PageHero, SectionHead } from '@/components/layout/PublicSections';
import { Blocks, Breadcrumbs, Related } from '@/components/layout/SeoPageViews';
import { JsonLd } from '@/components/seo/JsonLd';
import { ClippingPayCalculator } from '@/components/site/ClippingPayCalculator';
import { hrefFor } from '@/lib/hosts';
import { breadcrumbJsonLd, type Block } from '@/lib/seo-content';
import { docTitle, faqPageJsonLd, SITE_NAME, siteUrl } from '@/lib/site-content';

const PATH = '/clipping-pay-calculator';
const TITLE = 'Clipping pay calculator: what a clip earns per 1,000 views';
const DESCRIPTION = 'Free clipping pay calculator: enter views, pay per 1,000 views, the fee and the campaign’s per-clip limits to see what one clip and a month of clips earn. No sign-up.';

export const metadata: Metadata = {
  title: docTitle(TITLE),
  description: DESCRIPTION,
  alternates: { canonical: PATH },
  openGraph: { type: 'website', siteName: SITE_NAME, locale: 'en_US', url: PATH, title: TITLE, description: DESCRIPTION },
  twitter: { card: 'summary_large_image', title: TITLE, description: DESCRIPTION },
};

const BLOCKS: Block[] = [
  {
    heading: 'How the payout is worked out',
    paragraphs: ['The calculator follows the order most per-view campaigns use:'],
    ordered: [
      'Counted views divided by 1,000, times the rate: 50,000 views at $1.00 is $50.',
      'Limited to the campaign’s maximum payout per clip, if it has one, so one viral clip cannot use up the budget.',
      'Less the marketplace fee: Content Rewards keeps 10% of per-view pay, so $50 becomes $45.',
      'Nothing if the result is below the campaign’s minimum payout per clip.',
    ],
    after: [
      'Campaigns word their terms differently, for example whether the minimum applies before or after the fee, so treat the result as an estimate and read each brief.',
    ],
  },
  {
    heading: 'Where the typical numbers come from',
    paragraphs: [
      'The starting values are a typical campaign in November 2026: the most common rate was $1.00 per 1,000 views, Content Rewards took a 10% fee, and the median campaign set a $2 minimum and about a $200 maximum per clip. [Clipping pay rates](/guides/clipping-pay-rates) has the numbers by platform and category, with sources, and [Whop clipping campaigns](/guides/whop-clipping-campaigns) explains how payouts are made.',
    ],
  },
  {
    heading: 'Earn more per month',
    paragraphs: [
      'At around $1 per 1,000 views, the monthly total grows with the number of clips that keep a campaign’s rules, more than with any one clip. [How to start clipping for free](/guides/how-to-start-clipping-for-free) is the step-by-step plan, and Clip Network finds the moments in Twitch, YouTube and Kick streams, captions them and checks each clip against the campaign’s rules before it posts.',
    ],
    cta: 'Join the beta',
  },
];

const FAQS = [
  { q: 'How much does a clip with 100,000 views earn?', a: 'At $1.00 per 1,000 views, $100 before fees and $90 after a 10% fee, if all the views count and the campaign’s maximum per clip is higher.' },
  { q: 'What does CPM mean in clipping?', a: 'Cost per mille: the pay for every 1,000 counted views. A $1.00 CPM pays $1 for each 1,000 views a campaign counts.' },
  { q: 'Why did my clip earn less than the calculator shows?', a: 'Usually because fewer views counted: views from platforms or accounts the campaign does not count, views after its window, or views removed in its check for fake views.' },
  { q: 'Is the calculator free?', a: 'Yes. It needs no sign-up and runs in your browser; nothing you enter is sent anywhere.' },
];

function calculatorJsonLd() {
  const url = siteUrl();
  return {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: 'Clipping pay calculator',
    description: DESCRIPTION,
    url: `${url}${PATH}`,
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Any',
    isAccessibleForFree: true,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    publisher: { '@type': 'Organization', name: SITE_NAME, url },
  };
}

export default function ClippingPayCalculatorPage() {
  const trail = [{ path: PATH, name: 'Clipping pay calculator' }];
  return (
    <div className="min-h-screen bg-background text-foreground">
      <JsonLd data={calculatorJsonLd()} />
      <JsonLd data={breadcrumbJsonLd(trail)} />
      <JsonLd data={faqPageJsonLd(FAQS)} />
      <PublicNavbar />
      <main>
        <PageHero code="00:01" label="Free tool" title="Clipping pay calculator">
          See what one clip and a month of clips earn on a per-view campaign, after the fee and the campaign’s limits. No sign-up.
        </PageHero>
        <Breadcrumbs trail={trail} />
        <section aria-label="Calculator" className="px-4 pt-10 sm:px-6">
          <ClippingPayCalculator />
        </section>
        <div className="pt-16">
          <Blocks blocks={BLOCKS} />
        </div>
        <section className="space-y-8 px-4 py-20 sm:px-6">
          <SectionHead code="00:02" label="Questions" title="Short answers." />
          <FaqList items={FAQS} />
        </section>
        <div className="pb-20">
          <Related paths={['/guides/clipping-pay-rates', '/guides/how-to-start-clipping-for-free', '/guides/whop-clipping-campaigns', '/clipping-campaigns']} />
        </div>
      </main>
      <ClosingBand title={<>Clip more, <span className="italic">earn more.</span></>} secondary={{ href: hrefFor('/product'), label: 'See how it works' }}
        waitlistSource={`${PATH}#end`}>
        Clip Network finds the moments in your streams, captions them and checks every clip before it posts.
      </ClosingBand>
      <PublicFooter />
    </div>
  );
}
