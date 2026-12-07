import type { Metadata } from 'next';
import { SAAS_PLANS } from '@clip-network/shared';
import LandingPage from '@/components/home/LandingPage';
import { JsonLd } from '@/components/seo/JsonLd';
import { HOME_FAQS, faqPageJsonLd, siteJsonLd } from '@/lib/site-content';

export const metadata: Metadata = {
  title: { absolute: 'Clip Network: AI clip maker for streams, podcasts and videos, free to start' },
  description:
    'Turn streams, podcasts and long videos into captioned vertical clips, approve each one, then post to TikTok, Shorts and Reels. For clippers, creators and agencies. Free for 10 clips a month.',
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
