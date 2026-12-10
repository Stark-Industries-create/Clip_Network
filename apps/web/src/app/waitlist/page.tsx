import type { Metadata } from 'next';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { WaitlistStanding } from '@/components/site/WaitlistStanding';

/** The place-in-line page the waitlist email links to (clipnetwork.io/waitlist#t=…). Personal, so never indexed. */
export const metadata: Metadata = {
  title: 'Your place in line',
  description: 'Your place on the Clip Network private beta waitlist, and your invite link.',
  robots: { index: false, follow: false },
};

export default function WaitlistPage() {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <PublicNavbar />
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-16 sm:px-6 lg:py-24">
        <WaitlistStanding />
      </main>
      <PublicFooter />
    </div>
  );
}
