import type { Metadata } from 'next';
import { SAAS_PLANS } from '@clip-network/shared';
import LandingPage from '@/components/home/LandingPage';
import { JsonLd } from '@/components/seo/JsonLd';
import { HOME_FAQS, faqPageJsonLd, siteJsonLd } from '@/lib/site-content';

export const metadata: Metadata = {
  title: { absolute: 'Clip Network: AI Clip Maker for Twitch, Kick and YouTube Streams' },
  description:
    'AI clip maker for Twitch, Kick and YouTube streams: captioned vertical clips you approve, posted to TikTok, Shorts and Reels. 10 free clips a month.',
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
