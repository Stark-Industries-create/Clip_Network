import type { Metadata } from 'next';
import { SAAS_PLANS } from '@clip-network/shared';
import LandingPage from '@/components/home/LandingPage';
import { JsonLd } from '@/components/seo/JsonLd';
import { HOME_FAQS, faqPageJsonLd, siteJsonLd } from '@/lib/site-content';

export const metadata: Metadata = {
  title: { absolute: 'Clip Network: AI clipping software for streams, free to start' },
  description:
    'Clip Network is AI clipping software for Twitch, YouTube and Kick streams: AI picks the best moments, adds captions and sound effects, checks brand rules and posts clips to TikTok, Shorts and Reels. Free for 10 clips a month, no watermark.',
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
