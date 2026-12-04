import type { Metadata } from 'next';
import { Archivo, Bricolage_Grotesque, IBM_Plex_Mono, IBM_Plex_Sans } from 'next/font/google';
import './globals.css';
import { AuthProvider } from '@/components/providers/AuthProvider';
import { SITE_DESCRIPTION, SITE_NAME, siteUrl } from '@/lib/site-content';

// Every page is rendered per request so Next.js can put that request's CSP nonce (src/middleware.ts) on its
// scripts; a page prerendered at build time would carry no nonce and its scripts would be blocked.
export const dynamic = 'force-dynamic';

// Type system: Archivo (with its width axis) for headings, broadcast-graphics firm; IBM Plex Sans for reading;
// IBM Plex Mono for timecodes, counts and metadata, the detail that ties the look to video.
const plexSans = IBM_Plex_Sans({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--font-sans' });
const archivo = Archivo({ subsets: ['latin'], axes: ['wdth'], style: ['normal', 'italic'], variable: '--font-display' });
// Friendlier heading face for the signed-in app (see `app-calm` in globals.css).
const bricolage = Bricolage_Grotesque({ subsets: ['latin'], weight: ['500', '600', '700'], variable: '--font-casual' });
const plexMono = IBM_Plex_Mono({ subsets: ['latin'], weight: ['400', '500'], variable: '--font-mono' });

// Runs per request (force-dynamic), so PUBLIC_APP_URL from the server's environment sets every absolute URL.
export function generateMetadata(): Metadata {
  const url = siteUrl();
  return {
    metadataBase: new URL(url),
    title: { default: 'Clip Network: turn streams into short clips and post them', template: '%s · Clip Network' },
    description: SITE_DESCRIPTION,
    applicationName: SITE_NAME,
    keywords: [
      'stream clipping', 'clipping tool', 'AI clipping', 'Twitch clips', 'Kick clips', 'YouTube Shorts from streams',
      'TikTok clips', 'Instagram Reels', 'auto captions', 'clip agency software', 'clipping campaigns', 'stream highlights',
    ],
    openGraph: { type: 'website', siteName: SITE_NAME, url, locale: 'en_US', description: SITE_DESCRIPTION },
    twitter: { card: 'summary_large_image', description: SITE_DESCRIPTION },
    robots: { index: true, follow: true, googleBot: { index: true, follow: true, 'max-image-preview': 'large', 'max-snippet': -1, 'max-video-preview': -1 } },
    formatDetection: { telephone: false, email: false, address: false },
  };
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`dark ${plexSans.variable} ${archivo.variable} ${bricolage.variable} ${plexMono.variable}`}
      suppressHydrationWarning
    >
      <body>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
