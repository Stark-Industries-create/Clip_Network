import type { MetadataRoute } from 'next';
import { siteUrl } from '@/lib/site-content';
import { hostSplit } from '@/lib/hosts';

const PAGES: { path: string; priority: number; changeFrequency: 'weekly' | 'monthly' | 'yearly' }[] = [
  { path: '/', priority: 1, changeFrequency: 'weekly' },
  { path: '/product', priority: 0.9, changeFrequency: 'monthly' },
  { path: '/pricing', priority: 0.9, changeFrequency: 'monthly' },
  { path: '/docs', priority: 0.7, changeFrequency: 'monthly' },
  { path: '/register', priority: 0.6, changeFrequency: 'monthly' },
  { path: '/terms', priority: 0.2, changeFrequency: 'yearly' },
  { path: '/privacy', priority: 0.2, changeFrequency: 'yearly' },
];

export default function sitemap(): MetadataRoute.Sitemap {
  const url = siteUrl();
  // A sitemap lists its own host only; with the app on its own subdomain, sign-up is not on this one.
  const pages = hostSplit() ? PAGES.filter((p) => p.path !== '/register') : PAGES;
  return pages.map((p) => ({ url: `${url}${p.path === '/' ? '' : p.path}`, changeFrequency: p.changeFrequency, priority: p.priority }));
}
