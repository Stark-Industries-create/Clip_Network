import type { MetadataRoute } from 'next';
import { headers } from 'next/headers';
import { siteUrl } from '@/lib/site-content';
import { hostSplit, LANDING_PATHS } from '@/lib/hosts';

/** Public pages are open to every crawler, AI answer engines included; the signed-in app and API are not. */
export default async function robots(): Promise<MetadataRoute.Robots> {
  const url = siteUrl();
  // On the app's own host only the sign-up page is for search engines; the public pages are on the site host.
  const split = hostSplit();
  const host = ((await headers()).get('host') ?? '').toLowerCase();
  if (split && host === new URL(split.app).host) {
    return { rules: [{ userAgent: '*', allow: ['/register'], disallow: ['/'] }], sitemap: `${url}/sitemap.xml` };
  }
  return {
    rules: [
      {
        userAgent: '*',
        allow: [
          '/', '/product', '/features', '/pricing', '/docs', '/register', '/terms', '/privacy', '/refunds', '/guides', ...LANDING_PATHS,
          '/llms.txt', '/llms-full.txt',
        ],
        disallow: [
          '/api/', '/admin', '/dashboard', '/onboarding', '/settings', '/clips', '/campaigns', '/creators', '/sources',
          '/approvals', '/publishing', '/calendar', '/analytics', '/activity', '/social-accounts', '/routes', '/replays',
          '/livestreams', '/support', '/demo', '/auth/', '/reset-password', '/verify-email', '/forgot-password',
        ],
      },
    ],
    sitemap: `${url}/sitemap.xml`,
    host: url,
  };
}
