import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'How stream clipping works',
  description: 'How Clip Network finds the best moments in Twitch, YouTube and Kick streams, adds captions and sound effects, checks brand rules and posts approved clips to TikTok, Shorts and Reels.',
  alternates: { canonical: '/product' },
};

export default function ProductLayout({ children }: { children: React.ReactNode }) {
  return children;
}
