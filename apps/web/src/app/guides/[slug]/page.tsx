import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { GuideView } from '@/components/layout/SeoPageViews';
import { GUIDES, guide } from '@/lib/seo-content';
import { docTitle, SITE_NAME } from '@/lib/site-content';

export const dynamicParams = false;

export function generateStaticParams() {
  return GUIDES.map((g) => ({ slug: g.slug }));
}

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const g = guide((await params).slug);
  if (!g) return {};
  const path = `/guides/${g.slug}`;
  return {
    title: docTitle(g.title),
    description: g.description,
    alternates: { canonical: path },
    openGraph: {
      type: 'article',
      siteName: SITE_NAME,
      locale: 'en_US',
      url: path,
      title: g.title,
      description: g.description,
      publishedTime: g.published,
      modifiedTime: g.updated,
    },
    twitter: { card: 'summary_large_image', title: g.title, description: g.description },
  };
}

export default async function GuidePage({ params }: Props) {
  const g = guide((await params).slug);
  if (!g) notFound();
  return <GuideView guide={g} />;
}
