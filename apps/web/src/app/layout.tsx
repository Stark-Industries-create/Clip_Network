import type { Metadata } from 'next';
import { Archivo, Bricolage_Grotesque, IBM_Plex_Mono, IBM_Plex_Sans } from 'next/font/google';
import './globals.css';
import { AuthProvider } from '@/components/providers/AuthProvider';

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

export const metadata: Metadata = {
  title: 'Clip Network — Turn streams into short clips and post them',
  description:
    'Turn Twitch, YouTube, and Kick streams into captioned short clips with sound effects, then post the ones you approve to every major social platform from one place.',

};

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
