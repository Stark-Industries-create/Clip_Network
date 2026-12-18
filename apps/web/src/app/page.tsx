import type { Metadata } from 'next';
import { SAAS_PLANS } from '@clip-network/shared/client';
import LandingPage from '@/components/home/LandingPage';
import { JsonLd } from '@/components/seo/JsonLd';
import { HOME_FAQS, faqPageJsonLd, siteJsonLd } from '@/lib/site-content';

export const metadata: Metadata = {
  title: { absolute: 'Clip Network: AI Clip Maker for Streams, Podcasts and Videos' },
  description:
    'AI clip maker for streams, podcasts and long videos: Twitch, Kick, YouTube or your own upload in, captioned vertical clips out, posted to TikTok, Shorts and Reels.',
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
