import type { Metadata } from 'next';
import { JsonLd } from '@/components/seo/JsonLd';
import { publicPageJsonLd } from '@/lib/site-content';

export const metadata: Metadata = {
  title: 'How stream clipping works',
  description: 'How Clip Network finds the best moments in Twitch, YouTube and Kick streams, adds captions and sound effects, checks brand rules and posts approved clips to TikTok, Shorts and Reels.',
  alternates: { canonical: '/product' },
};

export default function ProductLayout({ children }: { children: React.ReactNode }) {
  return <>
    <JsonLd data={publicPageJsonLd('/product', 'How stream clipping works', metadata.description ?? '', 'WebPage')} />
    {children}
  </>;
}
