import type { Metadata } from 'next';
import { appHref } from '@/lib/hosts';

export const metadata: Metadata = {
  title: 'Create your account',
  description: 'Create a Clip Network workspace: the stream clipping tool that turns live streams into captioned short clips and posts them for you.',
  // Sign-up lives on the app host when the site and the app are split (lib/hosts.ts).
  alternates: { canonical: appHref('/register') },
};

export default function RegisterLayout({ children }: { children: React.ReactNode }) {
  return children;
}
