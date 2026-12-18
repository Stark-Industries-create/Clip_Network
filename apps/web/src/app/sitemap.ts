import type { MetadataRoute } from 'next';
import { siteUrl } from '@/lib/site-content';
import { hostSplit } from '@/lib/hosts';
import { GUIDES, LANDING_PAGES } from '@/lib/seo-content';

const PAGES: { path: string; priority: number; changeFrequency: 'weekly' | 'monthly' | 'yearly' }[] = [
  { path: '/', priority: 1, changeFrequency: 'weekly' },
  { path: '/product', priority: 0.9, changeFrequency: 'monthly' },
  { path: '/features', priority: 0.8, changeFrequency: 'monthly' },
  { path: '/pricing', priority: 0.9, changeFrequency: 'monthly' },
  { path: '/docs', priority: 0.7, changeFrequency: 'monthly' },
  { path: '/clipping-pay-calculator', priority: 0.7, changeFrequency: 'monthly' },
  { path: '/moment-finder', priority: 0.7, changeFrequency: 'monthly' },
  { path: '/about', priority: 0.3, changeFrequency: 'yearly' },
  { path: '/register', priority: 0.6, changeFrequency: 'monthly' },
  { path: '/terms', priority: 0.2, changeFrequency: 'yearly' },
  { path: '/privacy', priority: 0.2, changeFrequency: 'yearly' },
  { path: '/refunds', priority: 0.2, changeFrequency: 'yearly' },
];

// Built per request like every page (see app/layout.tsx), so its URLs use the server's PUBLIC_SITE_URL at run
// time. Prerendered, it would keep whatever origin the build happened to see.
export const dynamic = 'force-dynamic';

export default function sitemap(): MetadataRoute.Sitemap {
  const url = siteUrl();
  // A sitemap lists its own host only; with the app on its own subdomain, sign-up is not on this one.
  const pages = hostSplit() ? PAGES.filter((p) => p.path !== '/register') : PAGES;
  const core = pages.map((p) => ({ url: `${url}${p.path === '/' ? '' : p.path}`, changeFrequency: p.changeFrequency, priority: p.priority }));
  const newest = GUIDES.map((g) => g.updated).sort().at(-1);
  return [
    ...core,
    ...LANDING_PAGES.map((p) => ({ url: `${url}${p.path}`, lastModified: p.updated, changeFrequency: 'monthly' as const, priority: 0.8 })),
    { url: `${url}/guides`, lastModified: newest, changeFrequency: 'weekly' as const, priority: 0.6 },
    ...GUIDES.map((g) => ({ url: `${url}/guides/${g.slug}`, lastModified: g.updated, changeFrequency: 'monthly' as const, priority: 0.6 })),
  ];
}
