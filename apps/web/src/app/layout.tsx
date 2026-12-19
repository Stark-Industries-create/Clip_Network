import type { Metadata } from 'next';
import localFont from 'next/font/local';
import './globals.css';
import { AuthProvider } from '@/components/providers/AuthProvider';
import { SITE_DESCRIPTION, SITE_NAME, siteUrl } from '@/lib/site-content';

// Every page is rendered per request so Next.js can put that request's CSP nonce (src/middleware.ts) on its
// scripts; a page prerendered at build time would carry no nonce and its scripts would be blocked.
export const dynamic = 'force-dynamic';

// Type system: Archivo (with its width axis) for headings, broadcast-graphics firm; IBM Plex Sans for reading;
// IBM Plex Mono for timecodes, counts and metadata, the detail that ties the look to video.
// The font files ship with the app (Fontsource packages, SIL Open Font License), so building never depends on
// Google Fonts answering: its responses changed shape and broke next/font/google on a fresh server.
const plexSans = localFont({
  src: [
    { path: '../../node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2', weight: '400', style: 'normal' },
    { path: '../../node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff2', weight: '500', style: 'normal' },
    { path: '../../node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2', weight: '600', style: 'normal' },
    { path: '../../node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-700-normal.woff2', weight: '700', style: 'normal' },
  ],
  variable: '--font-sans',
});
// Upright only: italics appear in a few poster headline words, where the browser's slant of the condensed upright
// looks the same as the true italic (compared side by side), and the italic file alone was 101 KB per visit.
const archivo = localFont({
  src: [
    { path: '../../node_modules/@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2', weight: '100 900', style: 'normal' },
  ],
  // The width axis (62-125%) backs the font-stretch values in globals.css and the price/stat figures.
  declarations: [{ prop: 'font-stretch', value: '62% 125%' }],
  variable: '--font-display',
});
// Friendlier heading face for the signed-in app (see `app-calm` in globals.css).
const bricolage = localFont({
  src: '../../node_modules/@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2',
  weight: '200 800',
  variable: '--font-casual',
});
// The signed-in app's one face (see `app-calm` in globals.css): a plain newspaper grotesk for headings, reading
// and numbers alike, so pages read as one calm tool instead of a poster.
const schibsted = localFont({
  src: '../../node_modules/@fontsource-variable/schibsted-grotesk/files/schibsted-grotesk-latin-wght-normal.woff2',
  weight: '400 900',
  variable: '--font-app',
});
const plexMono = localFont({
  src: [
    { path: '../../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2', weight: '400', style: 'normal' },
    { path: '../../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2', weight: '500', style: 'normal' },
  ],
  variable: '--font-mono',
});

// Runs per request (force-dynamic), so PUBLIC_APP_URL from the server's environment sets every absolute URL.
export function generateMetadata(): Metadata {
  const url = siteUrl();
  return {
    metadataBase: new URL(url),
    title: { default: 'Clip Network: turn streams, podcasts and long videos into short clips', template: '%s · Clip Network' },
    description: SITE_DESCRIPTION,
    applicationName: SITE_NAME,
    keywords: [
      'AI clip maker', 'stream clipping', 'clipping software', 'auto clipper', 'Twitch clipper', 'Kick VOD clipper',
      'YouTube clip maker', 'AI clipping', 'YouTube Shorts from streams',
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
      className={`dark ${plexSans.variable} ${archivo.variable} ${bricolage.variable} ${schibsted.variable} ${plexMono.variable}`}
      suppressHydrationWarning
    >
      <body>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
