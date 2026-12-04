import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Join the beta',
  description: 'Get early access to Clip Network, the stream clipping tool that turns live streams into captioned short clips and posts them for you.',
  alternates: { canonical: '/register' },
};

export default function RegisterLayout({ children }: { children: React.ReactNode }) {
  return children;
}
