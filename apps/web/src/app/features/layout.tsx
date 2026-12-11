import type { Metadata } from 'next';
import { JsonLd } from '@/components/seo/JsonLd';
import { docTitle, publicPageJsonLd } from '@/lib/site-content';

export const metadata: Metadata = {
  title: docTitle('Features: AI clipping, captions, brand checks and posting'),
  description:
    'Everything Clip Network does: follows channels or takes uploads, finds the best moments, captions every word, checks your brand rules, waits for approval and posts to TikTok, Shorts, Reels and X.',
  alternates: { canonical: '/features' },
};

export default function FeaturesLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <JsonLd data={publicPageJsonLd('/features', 'Clip Network features', metadata.description ?? '', 'WebPage')} />
      {children}
    </>
  );
}
