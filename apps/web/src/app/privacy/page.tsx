import React from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { JsonLd } from '@/components/seo/JsonLd';
import { publicPageJsonLd } from '@/lib/site-content';
import { LEGAL_EMAIL, LegalPage } from '@/components/layout/LegalPage';

const description = 'Learn what Clip Network collects, how it uses recording and account data, and how to manage your privacy choices.';
export const metadata: Metadata = {
  title: 'Privacy Policy',
  description,
  alternates: { canonical: '/privacy' },
};

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy" updated="26 December 2026">
      <JsonLd data={publicPageJsonLd('/privacy', 'Privacy Policy', description)} />
      <p>This policy explains what Clip Network collects, why, who processes it for us, and your choices.</p>

      <h2>What we collect</h2>
      <ul>
        <li>Account details: name, email address, a securely hashed password, and when you last used the app.</li>
        <li>
          Waitlist details: your email address, the name and role you give, the page you joined from, your country (worked out from your
          connection, two letters only) and whether you joined with a friend&rsquo;s invite link.
        </li>
        <li>
          Where you came from: one first-party cookie (<code>cn_src</code>, kept 90 days) set on the first page of this site you open. It
          holds that page, the website that linked you here, any campaign tags in the link (utm_*) and an invite code, and is saved
          with your account when you sign up so we can see which pages bring people who use Clip Network. It holds nothing about
          you, and no other site can read it. We use no third-party tracking.
        </li>
        <li>
          Which account this browser signed in to last: one first-party cookie (<code>cn_known</code>, kept one year). It holds the
          account&rsquo;s id and a signature, and we use it only when someone signs up, to keep the Free plan to one account per person.
          For the same reason we check whether several accounts were made that day from the same network address and browser version.
        </li>
        <li>
          Counts of steps on this site: that a visit started, a link was pasted, moments were shown or sign-up was opened, and on
          which page. A count holds no name, address, cookie or link, so it cannot be traced to you.
        </li>
        <li>
          A YouTube link you paste before signing up: we use it to read that video&rsquo;s public captions and keep the result for up to six
          hours. Your browser loads the video&rsquo;s picture from YouTube.
        </li>
        <li>Workspace data: tagged channels, campaign rules, routing rules, clips and their review history.</li>
        <li>
          Connected accounts: the sign-in connection (access token) for each social account you connect, encrypted at rest and never shown in the
          browser.
        </li>
        <li>
          Recording data: captions, audio-derived transcripts and short video sections of the public recordings you ask us to
          clip, plus engagement numbers for clips you publish.
        </li>
        <li>Billing records from Creem, our payment provider. We never see or store full card numbers.</li>
      </ul>

      <h2>How we use it</h2>
      <p>
        To run the service: find moments, make and caption clips, publish to your destinations, show analytics, bill your
        plan, keep the service secure and answer support requests. We do not sell personal data.
      </p>

      <h2>Who processes data for us</h2>
      <ul>
        <li>Cloud hosting and file storage for clips and transcripts.</li>
        <li>
          Creem, our merchant of record, which takes payments for subscriptions and handles invoices, tax and refunds
          under its own privacy policy; and an email provider for account emails.
        </li>
        <li>
          Groq, a speech-to-text service, when enabled, which receives recording audio and returns its transcript; and AI
          ranking services, when enabled, which receive transcripts to find moments. They process it on our behalf.
        </li>
        <li>The social platforms you publish to, which receive the clips and captions you send them.</li>
      </ul>

      <h2>Retention and your rights</h2>
      <p>
        We keep workspace data while your workspace is active and delete it after you close it, except records we must keep
        by law. Videos you upload are removed 30 days after you last worked on their clips; the clips stay. Rejected clips are
        removed after 30 days, and clips never approved on the Free plan after 90 days. You can ask us to access, correct, export or delete your personal data, and disconnect any social account at
        any time in Social Accounts.
      </p>

      <h2>Contact</h2>
      <p>
        Privacy requests: <a href={`mailto:${LEGAL_EMAIL}`}>{LEGAL_EMAIL}</a>. See also our{' '}
        <Link href="/terms">Terms of Service</Link>.
      </p>
    </LegalPage>
  );
}
