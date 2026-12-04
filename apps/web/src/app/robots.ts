import type { MetadataRoute } from 'next';
import { siteUrl } from '@/lib/site-content';

/** Public pages are open to every crawler, AI answer engines included; the signed-in app and API are not. */
export default function robots(): MetadataRoute.Robots {
  const url = siteUrl();
  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/product', '/pricing', '/docs', '/register', '/terms', '/privacy', '/llms.txt'],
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
