import React from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { LEGAL_EMAIL, LegalPage } from '@/components/layout/LegalPage';
import { hrefFor } from '@/lib/hosts';

export const metadata: Metadata = {
  title: 'About Clip Network and how we write our guides',
  description: 'What Clip Network is, who it is for, and the rules behind our guides and comparison pages: only what the product does today, sources and dates on every figure, and corrections on request.',
  alternates: { canonical: '/about' },
};

/**
 * The about page, and the publishing principles every guide links to (guideJsonLd names it as the author's
 * publishingPrinciples). Keep the rules here in step with the header of lib/seo-content.ts.
 */
export default function AboutPage() {
  return (
    <LegalPage title="About Clip Network" updated="10 December 2026">
      <p>
        Clip Network turns streams, podcasts and long videos into captioned vertical clips. Add a Twitch, YouTube or Kick
        channel and each new recording is clipped: AI picks the moments, frames them for 9:16, adds word-by-word captions
        and sound effects, and checks every clip against the creator&apos;s rules before it can post. Clips you approve
        post to TikTok, YouTube Shorts, Instagram Reels, Facebook Reels and X.
      </p>
      <p>
        It is built for clippers, streamers and clipping agencies: people who clip the same channels every week, often for
        someone else, and need every clip to keep that person&apos;s rules. Clip Network is in private beta.
      </p>

      <h2 id="how-we-write">How we write our guides</h2>
      <p>The guides, use-case pages and comparisons on this site are written by the Clip Network team, to these rules:</p>
      <ul>
        <li>
          We describe only what Clip Network does today. Anything still being built or tested says so, like{' '}
          <Link href={hrefFor('/live-clipping')}>live clipping</Link>.
        </li>
        <li>
          Every figure that is not ours, such as clipping pay rates or another product&apos;s prices, names its source,
          links to it and says when it was checked.
        </li>
        <li>We do not invent numbers, rankings, reviews or customers.</li>
        <li>
          Comparison pages say up front that we make one of the products compared. They are based on each product&apos;s
          public pricing and feature pages, and make no claims about output quality we have not tested.
        </li>
        <li>Each page shows the date it was last updated, and we re-check figures when the sources change.</li>
      </ul>

      <h2>Corrections</h2>
      <p>
        If something on a page is wrong or out of date, including anything about another product, email{' '}
        <a href={`mailto:${LEGAL_EMAIL}`}>{LEGAL_EMAIL}</a> and we will check it and correct the page.
      </p>

      <h2>More</h2>
      <ul>
        <li><Link href={hrefFor('/product')}>How Clip Network works</Link></li>
        <li><Link href={hrefFor('/guides')}>All guides</Link></li>
        <li><Link href={hrefFor('/pricing')}>Pricing</Link></li>
        <li><Link href={hrefFor('/privacy')}>Privacy policy</Link></li>
      </ul>
    </LegalPage>
  );
}
