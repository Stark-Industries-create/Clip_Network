import { SAAS_PLANS } from '@clip-network/shared/client';
/**
 * Public copy that both the pages and their search data use, so the questions answered on screen and the
 * FAQPage / SoftwareApplication data search engines and answer engines read never drift apart.
 * Plain module (no 'use client'), so server layouts can import it for JSON-LD.
 */

export const SITE_NAME = 'Clip Network';

/**
 * A page's <title>: the brand suffix (" · Clip Network") only when the whole still fits in about 65
 * characters. Longer titles go out bare, so search results cut the brand, not the words people searched for.
 */
export function docTitle(title: string): { absolute: string } {
  const branded = `${title} · ${SITE_NAME}`;
  return { absolute: branded.length <= 65 ? branded : title };
}

export const SITE_DESCRIPTION =
  'Clip Network is an AI clipping tool: it turns Twitch, YouTube and Kick streams, podcasts and any long video you upload into captioned vertical clips with sound effects, checks each one against your brand rules, and posts the ones you approve to TikTok, YouTube Shorts, Instagram Reels, Facebook Reels and X.';

/**
 * The public site's origin: PUBLIC_SITE_URL (the apex domain when the site and the app are on separate hosts),
 * else PUBLIC_APP_URL (one host serves both), else a local default for development.
 * The API's origin is never a fallback: canonical URLs, the sitemap and JSON-LD must name a host that serves pages.
 */
export function siteUrl(): string {
  const raw = process.env.PUBLIC_SITE_URL?.trim() || process.env.NEXT_PUBLIC_SITE_URL?.trim() || process.env.PUBLIC_APP_URL?.trim() || process.env.NEXT_PUBLIC_APP_URL?.trim() || 'http://localhost:3000';
  try {
    return new URL(raw).origin;
  } catch {
    return 'http://localhost:3000';
  }
}

export type Faq = { q: string; a: string };

/**
 * Clip Network's own official social profiles, published as the organization's sameAs so search engines and
 * answer engines tie them to this site. Add a profile's full URL here once it exists; never a personal account
 * or one Clip Network does not control.
 */
export const SOCIAL_PROFILES: string[] = [];

export const HOME_FAQS: Faq[] = [
  {
    q: 'What is stream clipping?',
    a: 'Stream clipping is cutting the best moments of a long live stream or video into short vertical clips for TikTok, YouTube Shorts and Instagram Reels. Clip Network finds those moments for you, adds captions and sound effects, and posts the clips you approve.',
  },
  {
    q: 'How does Clip Network work?',
    a: 'Add the creator channels you clip, set your campaign rules, and choose where clips should post. We find the best stream moments, add captions and sound effects, check each clip against your rules, and line up approved clips for your social accounts.',
  },
  {
    q: 'Which creator platforms are supported?',
    a: 'We clip streams and videos from Twitch, YouTube and Kick, and any long video you upload, such as a podcast, interview or webinar. Clips can post to TikTok, YouTube Shorts, Instagram Reels, Facebook Reels and X.',
  },
  {
    q: 'Can I review clips before publishing?',
    a: 'Yes. By default every clip waits in your Approval queue until someone on your team approves it. If you turn on Autopilot (Starter and up), clips that pass your checks are approved for you, at once or after a wait you choose; clips flagged for a problem always wait for a person.',
  },
  {
    q: 'How do brand checks work?',
    a: 'Every clip is checked against your required campaign topics, banned words, clickbait patterns, and no-logo rule. Clips that fail are held back and never posted.',
  },
  {
    q: 'Can I cancel my subscription?',
    a: 'Yes. Workspace owners and admins can cancel anytime from Settings → Billing. Your workspace moves to the Free plan and keeps its clips.',
  },
  {
    q: 'Does the platform support agencies?',
    a: 'Yes. One workspace holds all your clients: Pro manages up to 50 creators and 50 social accounts. Invite your team as owners, admins, members, or viewers, set posting rules for each creator, and see a history of who did what.',
  },
];

export const BILLING_FAQ: Faq[] = [
  { q: 'What do I get on Free?', a: `${SAAS_PLANS.FREE.monthlyClipLimit} clips and ${SAAS_PLANS.FREE.monthlyAnalysisHours} hours of video a month, in ${SAAS_PLANS.FREE.editingStyles?.length} editing styles. ${SAAS_PLANS.FREE.hdClips} of the clips can be in full HD with no watermark; the rest are in standard quality with a small Clip Network watermark. You paste or upload each video. No card needed.` },
  { q: 'What does Starter add?', a: 'Every editing style and your own, and the work happens without you. New streams on your channels are clipped automatically, Autopilot can approve and post the clips that pass your checks, and you can schedule posts. Your clips also go ahead of Free in the queue.' },
  { q: 'Who takes the payment?', a: 'Creem, our merchant of record, takes the payment and handles sales tax and VAT for you.' },
  { q: 'When does my new plan start?', a: 'As soon as Creem confirms the payment. Until then your current plan stays as it is.' },
  { q: 'Can I cancel?', a: 'Yes, any time from Billing in your workspace settings. Your plan stays active until the end of the period you paid for.' },
  { q: 'Can I get a refund?', a: 'Yes. Ask within 14 days of a charge and you get it back in full, first payment or renewal. See the Refund Policy.' },
  { q: 'Does anything post without my OK?', a: 'Manual approval is the default on every plan. If you enable Autopilot on a paid plan, eligible clips that pass your checks can post automatically. Flagged clips still wait for a person.' },
];

export function faqPageJsonLd(faqs: Faq[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  };
}

/** Organization + WebSite + SoftwareApplication, for the home page. */
export function siteJsonLd(plans: { name: string; priceMonthlyUsd: number }[]) {
  const url = siteUrl();
  // Other things share the name (clipping-payout networks, an image-text AI model), so the data spells out
  // the other ways people write this one's name and what it is.
  const alternateName = ['ClipNetwork', 'clipnetwork.io'];
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': `${url}/#org`,
        name: SITE_NAME,
        alternateName,
        url,
        logo: `${url}/brand/logo-512.png`,
        description: 'Clip Network makes AI clipping software for streams, podcasts and long videos, for solo clippers, creators and agencies.',
        ...(SOCIAL_PROFILES.length ? { sameAs: SOCIAL_PROFILES } : {}),
      },
      { '@type': 'WebSite', '@id': `${url}/#site`, name: SITE_NAME, alternateName, url, publisher: { '@id': `${url}/#org` } },
      {
        '@type': 'SoftwareApplication',
        '@id': `${url}/#app`,
        name: SITE_NAME,
        alternateName,
        url,
        applicationCategory: 'MultimediaApplication',
        applicationSubCategory: 'Video clipping and social media scheduling',
        operatingSystem: 'Web',
        description: SITE_DESCRIPTION,
        publisher: { '@id': `${url}/#org` },
        offers: plans.map((p) => ({ '@type': 'Offer', name: p.name, price: p.priceMonthlyUsd.toFixed(2), priceCurrency: 'USD' })),
        featureList: [
          'Finds the best moments in streams, podcasts and long videos',
          'Word-by-word captions and sound effects',
          'Vertical, square and landscape formats',
          'Brand rule checks before anything posts',
          'Approval queue or autopilot posting',
          'Posts to TikTok, YouTube Shorts, Instagram Reels, Facebook Reels and X',
        ],
      },
    ],
  };
}

export function publicPageJsonLd(path: string, name: string, description: string, type = 'WebPage') {
  const origin = siteUrl();
  const url = `${origin}${path}`;
  return {
    '@context': 'https://schema.org',
    '@type': type,
    '@id': url,
    url,
    name,
    description,
    isPartOf: { '@id': `${origin}/#site` },
    ...(path === '/product' || path === '/docs' ? { about: { '@id': `${origin}/#app` } } : {}),
  };
}

/** A JSON-LD payload as a string that is safe inside a <script> element. */
export function jsonLdString(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}
