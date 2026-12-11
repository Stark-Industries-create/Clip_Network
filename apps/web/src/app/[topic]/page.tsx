import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { LandingView } from '@/components/layout/SeoPageViews';
import { LANDING_PAGES, landingPage } from '@/lib/seo-content';
import { docTitle, SITE_NAME } from '@/lib/site-content';

/** The search landing pages (/twitch-clip-maker and the rest of LANDING_PATHS); any other top-level path is a 404. */
export const dynamicParams = false;

export function generateStaticParams() {
  return LANDING_PAGES.map((p) => ({ topic: p.path.slice(1) }));
}

type Props = { params: Promise<{ topic: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = landingPage(`/${(await params).topic}`);
  if (!page) return {};
  return {
    title: docTitle(page.title),
    description: page.description,
    alternates: { canonical: page.path },
    openGraph: { type: 'website', siteName: SITE_NAME, locale: 'en_US', url: page.path, title: page.title, description: page.description },
    twitter: { card: 'summary_large_image', title: page.title, description: page.description },
  };
}

export default async function TopicPage({ params }: Props) {
  const page = landingPage(`/${(await params).topic}`);
  if (!page) notFound();
  return <LandingView page={page} />;
}
