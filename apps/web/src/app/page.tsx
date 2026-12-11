import type { Metadata } from 'next';
import { SAAS_PLANS } from '@clip-network/shared';
import LandingPage from '@/components/home/LandingPage';
import { JsonLd } from '@/components/seo/JsonLd';
import { HOME_FAQS, faqPageJsonLd, siteJsonLd } from '@/lib/site-content';

export const metadata: Metadata = {
  title: { absolute: 'Clip Network: AI Clip Maker for Streams and Podcasts' },
  description:
    'Turn streams, podcasts and long videos into captioned vertical clips, approve each one and post to TikTok, Shorts and Reels. Free for 10 clips a month.',
  alternates: { canonical: '/' },
};

export default function HomePage() {
  return (
    <>
      <JsonLd data={siteJsonLd(Object.values(SAAS_PLANS))} />
      <JsonLd data={faqPageJsonLd(HOME_FAQS)} />
      <LandingPage />
    </>
  );
}
