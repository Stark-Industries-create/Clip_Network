import React from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { JsonLd } from '@/components/seo/JsonLd';
import { publicPageJsonLd } from '@/lib/site-content';
import { LEGAL_EMAIL, LegalPage } from '@/components/layout/LegalPage';

const description = 'Read the Clip Network terms for content permissions, automatic publishing, billing and use of the service.';
export const metadata: Metadata = {
  title: 'Terms of Service',
  description,
  alternates: { canonical: '/terms' },
};

export default function TermsPage() {
  return (
    <LegalPage title="Terms of Service" updated="24 December 2026">
      <JsonLd data={publicPageJsonLd('/terms', 'Terms of Service', description)} />
      <p>
        These terms govern your use of Clip Network, a service that finds moments in creator recordings, turns them into
        short vertical clips and publishes them to social accounts you connect. Clip Network (&quot;we&quot;) provides the
        service. By creating a workspace you agree to these terms on behalf of yourself and the organisation you represent.
      </p>

      <h2>Who can use Clip Network</h2>
      <p>
        You must be at least 16. If you are under 18, a parent or guardian must agree to these terms and is responsible for
        your use. If you sign up for a company or a client, you confirm you may agree for them. Keep your sign-in details
        private: you are responsible for what happens in your workspace, including what the people you invite do.
      </p>

      <h2>Your content and permissions</h2>
      <ul>
        <li>
          Each time you paste a link, tag a channel or upload a file, you confirm that you own the recording or have permission
          from its owner to clip it and post the clips. A recording being public does not give you that permission.
        </li>
        <li>
          You also confirm that you have the permissions you need for the people, music and brands that appear in it. Keep
          proof of your permissions; we may ask for it.
        </li>
        <li>
          You keep all rights to your content. You allow us, worldwide and free of charge, to do what the service needs for you:
          download the parts of recordings needed for analysis and clips, store them, transcribe the audio, make clips, and
          publish them to the destinations you choose. This ends when the content is deleted, apart from backups and
          records the law makes us keep.
        </li>
        <li>We do not use your clips in our own marketing unless you agree first.</li>
        <li>
          You must follow the rules of every platform you use through Clip Network, including YouTube, Twitch, Kick,
          Instagram, Facebook, TikTok and X.
        </li>
      </ul>

      <h2>Copyright complaints</h2>
      <p>
        If a clip made or posted through Clip Network uses your work without permission, email{' '}
        <a href={`mailto:${LEGAL_EMAIL}`}>{LEGAL_EMAIL}</a> with:
      </p>
      <ul>
        <li>your name and contact details, and who you act for if it is not you;</li>
        <li>the work that was used, and a link to each clip or post;</li>
        <li>
          a statement that you believe in good faith the use is not allowed, that what you wrote is accurate, and that you are
          the owner or may act for them;
        </li>
        <li>your signature; typing your full name is enough.</li>
      </ul>
      <p>
        When a complaint is valid we remove the clip from Clip Network and tell the workspace that made it. A clip already
        posted to a social platform also has to be reported there. If your clip was removed by mistake, reply to our email and
        explain why you may use the recording. We close workspaces that break copyright repeatedly.
      </p>

      <h2>Connected accounts and automatic publishing</h2>
      <ul>
        <li>Only connect social accounts that are yours or that you are allowed to post to. You can disconnect them at any time.</li>
        <li>
          Clips are held for human approval unless you turn on automatic publishing for your workspace and for each destination
          account. When automatic publishing is on, you are responsible for what is posted to your accounts.
        </li>
      </ul>

      <h2>Automatic results</h2>
      <p>
        Clips, captions, titles, translations and scores are made by software and can be wrong. Watch a clip before you post
        it. A score is an estimate, not a promise of views, followers or income.
      </p>

      <h2>Acceptable use</h2>
      <p>You may not use Clip Network to:</p>
      <ul>
        <li>clip or post content you have no permission for, or get around a platform&apos;s access controls;</li>
        <li>break the law, or make or post content that is hateful, threatening, sexually explicit or harmful to children;</li>
        <li>deceive viewers, impersonate someone, or edit a person&apos;s words so they appear to say something they did not;</li>
        <li>send spam, or buy, sell or fake views, likes, comments or followers;</li>
        <li>access other workspaces, disrupt the service, copy it by automated means, or work around plan limits;</li>
        <li>resell access to the service, or share it outside your workspace, without our written agreement.</li>
      </ul>

      <h2>Plans and billing</h2>
      <ul>
        <li>
          Our order process is conducted by Dodo Payments, which is the Merchant of Record for all our orders. Dodo
          Payments processes the payment, issues the invoice, and handles refunds and sales tax or VAT.
        </li>
        <li>
          Paid plans are billed in advance for each billing period and renew automatically until cancelled. Prices are shown on the{' '}
          <Link href="/pricing">pricing page</Link>; Dodo Payments adds sales tax or VAT where it applies.
        </li>
        <li>
          Plan limits (clips, analysed recording hours, creators and accounts) reset each billing period. If a payment
          fails, the workspace keeps its plan for 7 days and then moves to Free limits until the payment goes through.
        </li>
        <li>If the price of your plan goes up, we email you before the new price applies, so you can cancel first.</li>
        <li>
          You can cancel at any time in Settings &gt; Plan &amp; billing; access continues until the end of the paid period.
          Refunds follow our <Link href="/refunds">Refund Policy</Link>.
        </li>
      </ul>

      <h2>Closing a workspace</h2>
      <p>
        You can close your workspace at any time in Settings. We may suspend or close a workspace that breaks these terms,
        puts the service or other people at risk, or receives valid copyright complaints. We tell you why, unless the law or
        safety prevents it. Download the clips you want to keep before you close a workspace.
      </p>

      <h2>Service and liability</h2>
      <ul>
        <li>
          The service depends on third-party platforms that can change or limit access. We provide it as is and do not promise
          that it will always be available, on time or free of errors.
        </li>
        <li>
          To the extent the law allows, we are not liable for indirect losses, such as lost income, views, data or social
          accounts, or for content published at your direction.
        </li>
        <li>
          To the extent the law allows, our total liability to you is limited to what you paid for Clip Network in the 12
          months before the claim, or 100 US dollars if that is more.
        </li>
        <li>
          If someone makes a claim against us because of content you clipped or posted, or because you broke these terms, you
          cover the losses and reasonable legal costs it causes us.
        </li>
        <li>Nothing here limits rights the law gives you that cannot be limited.</li>
      </ul>

      <h2>Changes to these terms</h2>
      <p>
        We may update these terms as the service changes. The date at the top shows the latest version. If a change matters to
        you, we tell you by email or in the app before it applies. If you keep using Clip Network after that, you accept it.
      </p>

      <h2>Contact</h2>
      <p>
        Questions or copyright complaints: <a href={`mailto:${LEGAL_EMAIL}`}>{LEGAL_EMAIL}</a>. See also our{' '}
        <Link href="/privacy">Privacy Policy</Link> and <Link href="/refunds">Refund Policy</Link>.
      </p>
    </LegalPage>
  );
}
