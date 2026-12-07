import type { Metadata } from 'next';
import { JsonLd } from '@/components/seo/JsonLd';
import { publicPageJsonLd } from '@/lib/site-content';

export const metadata: Metadata = {
  title: 'Help guide',
  description: 'Set up Clip Network: add creator channels, connect TikTok, YouTube, Instagram, Facebook and X, set brand rules, approve clips and schedule posts.',
  alternates: { canonical: '/docs' },
};

export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return <>
    <JsonLd data={publicPageJsonLd('/docs', 'Clip Network help guide', metadata.description ?? '', 'WebPage')} />
    {children}
  </>;
}
