/**
 * Copy for the search landing pages (/twitch-clip-maker and the rest of LANDING_PATHS in lib/hosts.ts) and the
 * guides under /guides. One source for the page text, its FAQPage / Article / HowTo data and llms-full.txt, so
 * what search and answer engines read never drifts from what people see.
 *
 * Rule for every line here: only what the product does today (see public/llms.txt, /product and /docs). No
 * invented numbers, rankings or customer claims. Plan figures come from SAAS_PLANS.
 */
import { SAAS_PLANS } from '@clip-network/shared/client';
import type { LANDING_PATHS } from './hosts';
import { SITE_NAME, siteUrl, type Faq } from './site-content';

/** A comparison table: the first column names the row, the rest are one column per product or plan. */
export type BlockTable = { caption: string; columns: string[]; rows: string[][]; note?: string; sources?: { href: string; label: string }[] };
/**
 * A section of a page. Paragraphs, list items and table cells may carry inline links written as Markdown,
 * `[anchor](/path)`; splitInlineLinks parses them for the page, plainText strips them for search data.
 */
export type Block = {
  heading: string;
  paragraphs: string[];
  bullets?: string[];
  /** A numbered sequence, for steps that happen in order. */
  ordered?: string[];
  table?: BlockTable;
  /** Paragraphs after the list or table. */
  after?: string[];
  /** Label of a sign-up button closing the section. */
  cta?: string;
  /** A screenshot of Clip Network shown after the paragraphs (files in public/media/guides). */
  figure?: Figure;
};

/** Screenshots of Clip Network itself, never of other products. */
export type Figure = { src: string; alt: string; caption: string; width: number; height: number };

export const FIGURES = {
  paste: {
    src: '/media/guides/paste-a-recording.png', width: 756, height: 364,
    alt: 'Clip Network home screen with a Twitch video link pasted into the box and a Get clips in 1 click button',
    caption: 'Paste one stream or video link and Clip Network finds the moments and makes the clips.',
  },
  brief: {
    src: '/media/guides/campaign-brief.png', width: 768, height: 830,
    alt: 'Clip Network campaign form with a campaign brief, approval setting, TikTok, Instagram Reels and YouTube Shorts selected, and caption guidelines',
    caption: 'A campaign brief in Clip Network: the platforms it pays for and the rules every clip is checked against before it can post.',
  },
  queue: {
    src: '/media/guides/review-queue.png', width: 974, height: 523,
    alt: 'Clip Network approval queue with two clips, each showing its brand check score of 100 out of 100, a note to check before approving, and Approve and post, Reject and Edit buttons',
    caption: 'The approval queue: every clip shows its brand check score and any note to check before it can post.',
  },
  autoClip: {
    src: '/media/guides/auto-clip-settings.png', width: 392, height: 516,
    alt: 'Clip Network channel settings with the Watch channel for new videos switch on and the Clip Shorts too switch off',
    caption: 'Channel settings: switch on watching once, and each new recording on the channel is clipped without anyone starting it.',
  },
  calculator: {
    src: '/media/guides/pay-calculator.png', width: 1000, height: 441,
    alt: 'Clipping pay calculator showing 50,000 counted views at $1 per 1,000 views, a 10% fee and $45 paid for the clip',
    caption: 'The clipping pay calculator: counted views, rate, fee and per-clip limits give what one clip pays.',
  },
} satisfies Record<string, Figure>;

const INLINE_LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;

/** Text split into plain runs and `[label](href)` links, in order. */
export function splitInlineLinks(text: string): (string | { label: string; href: string })[] {
  const out: (string | { label: string; href: string })[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE_LINK)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push({ label: m[1], href: m[2] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Text with its inline links reduced to their anchors (for JSON-LD and meta tags). */
export function plainText(text: string): string {
  return text.replace(INLINE_LINK, '$1');
}

/** Text with its inline site links made absolute (for llms-full.txt). */
export function absoluteLinks(text: string, origin: string): string {
  return text.replace(INLINE_LINK, (_, label: string, href: string) => `[${label}](${href.startsWith('/') ? origin + href : href})`);
}

export type LandingPage = {
  path: (typeof LANDING_PATHS)[number];
  comparison?: boolean;
  /** Who wrote the page and what it is based on, shown under the headline (comparison pages). */
  disclosure?: string;
  /** The <title> (the site name is added by the layout template). */
  title: string;
  description: string;
  /** The small label above the headline. */
  label: string;
  h1: string;
  /** Answer-first paragraph: the sentence an answer engine should be able to quote. */
  answer: string;
  steps: { name: string; text: string }[];
  blocks: Block[];
  faqs: Faq[];
  related: string[];
  updated: string;
  /** The other products a comparison page describes, named in its structured data. */
  competitors?: { name: string; url: string }[];
  /** A hub page's map of the pages under it, grouped, shown as a grid and listed in its structured data. */
  hub?: HubGroup[];
};

export type HubGroup = { label: string; paths: string[] };

export type Guide = {
  slug: string;
  title: string;
  description: string;
  h1: string;
  answer: string;
  published: string;
  updated: string;
  blocks: Block[];
  faqs: Faq[];
  related: string[];
  /** Steps of a how-to guide, published as HowTo data (the page shows them in an ordered block). */
  howTo?: { name: string; text: string }[];
};

const { FREE, STARTER, PRO, ENTERPRISE } = SAAS_PLANS;
const PLAN_LINE = `Free includes ${FREE.monthlyClipLimit} clips a month from links you paste. Paid plans also clip new streams automatically: Starter ($${STARTER.priceMonthlyUsd}/month) includes ${STARTER.monthlyClipLimit} clips and ${STARTER.maxCreators} creators, Pro ($${PRO.priceMonthlyUsd}/month) ${PRO.monthlyClipLimit} clips and ${PRO.maxCreators} creators, and Enterprise ($${ENTERPRISE.priceMonthlyUsd}/month) ${ENTERPRISE.monthlyClipLimit.toLocaleString('en-US')} clips and ${ENTERPRISE.maxCreators} creators.`;

const POSTS_TO = 'TikTok, YouTube Shorts, Instagram Reels, Facebook Reels and X';

const SHARED_STEPS = {
  add: { name: 'Add the channel', text: 'Paste the creator’s Twitch, YouTube or Kick channel on the Creators page and choose the framing, caption style, sound effects and brand rules for that creator.' },
  pick: { name: 'Pick or accept the moments', text: 'Each new recording is listed. Let Clip Network suggest the strongest moments, or set a start and end time and a hook title yourself.' },
  make: { name: 'Clip, caption and check', text: 'Each moment is cut to vertical video with word-by-word captions and sound effects, then scored out of 100 against your brand rules.' },
  approve: { name: 'Approve and post', text: `Approve clips in the queue (or let Autopilot approve the ones that pass), and they post to the ${POSTS_TO} accounts you connected, at once or on a schedule.` },
};

const UPDATED = '2026-12-04';
/** When the clipping pay figures below were last checked against their sources. */
const RATES_CHECKED = '2026-12-10';
const RATES_SOURCES = [
  { href: 'https://contentrewards.com/articles/clipping-data', label: 'Content Rewards, clipping data (November 2026)' },
  { href: 'https://whop.com/blog/content-rewards/', label: 'Whop, Content Rewards' },
];
/** The stream clipping hub and the guides added with it. */
const GUIDES_UPDATED = '2026-12-07';
/** When the OpusClip comparison's prices and features were last checked against both products' own pages. */
const COMPARISON_CHECKED = '2026-12-07';
const COMPARISON_CHECKED_LABEL = 'December 7, 2026';
/** When the Klap and Submagic pages were checked against those products' own pricing and feature pages. */
const ALTERNATIVES_CHECKED = '2026-12-10';
const ALTERNATIVES_CHECKED_LABEL = 'December 10, 2026';
/** When the Vyro guide was checked against Vyro's and Content Rewards' own pages. */
const VYRO_CHECKED = '2026-12-11';
const VYRO_CHECKED_LABEL = 'December 11, 2026';
/** The YouTube, Kick VOD and OpusClip-alternatives pages, the new guides and the clipping hub on /auto-clipper. */
const HUB_UPDATED = '2026-12-11';
/** Landing pages and guides refreshed from the December 2026 search and answer-engine review. */
const SEO_REFRESH = '2026-12-14';
/** Pages rewritten from the first 18 days of Search Console data (December 3 to 20, 2026). */
const SEARCH_DATA_REFRESH = '2026-12-23';
/** Pages retitled and relinked from Search Console data up to December 22, 2026; their figures were not rechecked. */
const SEARCH_DATA_REFRESH_2 = '2026-12-24';
/** When the OpusClip alternatives roundup was checked against each product’s own pages. */
const ROUNDUP_CHECKED = '2026-12-17';
const ROUNDUP_CHECKED_LABEL = 'December 17, 2026';
const OPUS = { name: 'OpusClip', url: 'https://www.opus.pro/' };
const KLAP = { name: 'Klap', url: 'https://klap.app/' };
const SUBMAGIC = { name: 'Submagic', url: 'https://www.submagic.co/' };
/** Every plan's real limits and prices, from SAAS_PLANS, as a table answer engines can read. */
const PLAN_TABLE: BlockTable = {
  caption: 'Clip Network plans and prices',
  columns: ['Plan', 'Price', 'Clips a month', 'Recording hours a month', 'Longest recording', 'Creators', 'Social accounts'],
  rows: [FREE, STARTER, PRO, ENTERPRISE].map((plan) => [
    plan.name,
    plan.priceMonthlyUsd === 0 ? '$0' : `$${plan.priceMonthlyUsd}/month`,
    plan.monthlyClipLimit.toLocaleString('en-US'),
    plan.monthlyAnalysisHours.toLocaleString('en-US'),
    `${plan.maxRecordingHours} hours`,
    plan.maxCreators.toLocaleString('en-US'),
    plan.maxSocialAccounts.toLocaleString('en-US'),
  ]),
  note: `US dollars on monthly billing; yearly billing costs ten months for twelve. Paid plans add no watermark; Free has ${FREE.hdClips} clips a month without one. Taxes may be added at checkout.`,
  sources: [{ href: '/pricing', label: 'Clip Network pricing' }],
};
/** Free plans and stream support of Clip Network and the tools people compare it with, from each tool's own pages. */
const FREE_PLANS_TABLE: BlockTable = {
  caption: 'Clip Network, OpusClip, Klap and Submagic free plans and stream support compared',
  columns: ['What to compare', 'Clip Network', 'OpusClip', 'Klap', 'Submagic'],
  rows: [
    ['Free use', `Free plan: ${FREE.monthlyClipLimit} clips and ${FREE.monthlyAnalysisHours} hours of footage a month. Download or post.`, 'Free plan: 60 credits a month. Imports from YouTube and local files.', 'Free trial on one video, no card.', 'Credits for one Magic Clips run a month.'],
    ['Free exports', `${FREE.hdClips} clips a month in full HD with no watermark; the rest in standard quality with one.`, 'Watermarked, available for three days.', 'Downloading or posting needs a paid plan.', 'Exporting needs a paid plan.'],
    ['Entry paid plan', `Starter, $${STARTER.priceMonthlyUsd}/month: ${STARTER.monthlyClipLimit} clips.`, 'Starter, $15/month: 150 credits.', 'Basic, $29/month: 100 clips.', 'Starter, $19/month: 15 captioned videos, 5 long videos clipped.'],
    ['Twitch and Kick', 'Follow Twitch, YouTube and Kick channels, or paste a VOD link. Any plan.', 'Twitch link import on Pro and Business.', 'Its pages describe YouTube links and uploads, not Twitch or Kick.', 'Its pages list uploads, Google Drive and YouTube links, not Twitch or Kick.'],
    ['New recordings', 'On Starter and up, each new recording on a followed channel is clipped automatically.', 'Automatic import from a verified YouTube account on Starter and above.', 'Its pages do not describe following a channel.', 'Its pages do not describe following a channel.'],
    ['Checks before posting', 'Every clip is scored against your rules. Manual approval by default; flagged clips always wait for a person.', 'Its pricing page does not describe rule checks or an approval step.', 'A virality score per clip. No rule checks or approval step described.', 'A shared team workspace. No rule checks or approval step described.'],
  ],
  note: `OpusClip checked ${COMPARISON_CHECKED_LABEL}; Klap and Submagic checked ${ALTERNATIVES_CHECKED_LABEL}. Prices are in US dollars on monthly billing; taxes may be added at checkout, and each tool also lists yearly billing. Plans change, so check each pricing page before you buy.`,
  sources: [
    { href: '/pricing', label: 'Clip Network pricing' },
    { href: 'https://www.opus.pro/pricing', label: 'OpusClip pricing' },
    { href: 'https://help.opus.pro/docs/article/video-sources-supported', label: 'OpusClip supported video sources' },
    { href: 'https://klap.app/pricing', label: 'Klap pricing' },
    { href: 'https://www.submagic.co/pricing', label: 'Submagic pricing' },
  ],
};
const TRY_BOTH_STEPS = [
  { name: 'Pick one recording', text: 'Use a stream or long video you have permission to clip, one that represents a normal week of work.' },
  { name: 'Clip it in both tools', text: 'Generate vertical clips from the same recording and compare the moments chosen, the captions and the framing.' },
  { name: 'Review before publishing', text: 'Correct a caption, check a clip that breaks one of your rules, and see what each tool needs from you before the clip goes out.' },
  { name: 'Price your real month', text: 'Count recording hours, finished clips and the accounts you post to, then check the plan each tool needs for that month.' },
];
const CN_POSTING = 'Posts approved clips to YouTube Shorts, Instagram Reels, Facebook Reels and X, at once or on a schedule. TikTok posts go to the account’s TikTok inbox to finish in the app.';

export const LANDING_PAGES: LandingPage[] = [
  {
    path: '/twitch-clip-maker',
    title: 'Twitch clipper: free AI Twitch clip maker for TikTok',
    description: `Free Twitch clipper and AI clip generator: it picks the best moments of each stream and cuts them into captioned vertical clips for TikTok, Shorts and Reels. ${FREE.monthlyClipLimit} clips a month free.`,
    label: 'Twitch',
    h1: 'Twitch clipper and clip maker for vertical video',
    answer: `Clip Network turns Twitch stream recordings into captioned vertical clips. Add a Twitch channel, and each new recording is listed; Clip Network suggests the strongest moments (or you pick them), frames them for 9:16 with the facecam above the gameplay, adds word-by-word captions and sound effects, checks your brand rules and posts the clips you approve to ${POSTS_TO}.`,
    steps: [SHARED_STEPS.add, SHARED_STEPS.pick, SHARED_STEPS.make, SHARED_STEPS.approve],
    blocks: [
      {
        heading: 'Built for how Twitch streams look',
        paragraphs: [
          'A Twitch stream is usually wide gameplay with a small facecam in a corner. Cropping the middle for a phone loses the streamer. Clip Network frames each creator once: facecam on top and gameplay below, or a centred crop for just-chatting streams, and every clip from that channel uses it.',
        ],
        bullets: [
          'Formats: vertical 9:16, square 1:1, portrait 4:5 and landscape 16:9',
          'Captions timed to each spoken word, in one of more than 50 editing styles',
          'Sound effects (whooshes, pops, risers, booms) on the cuts',
          'A hook title on the clip if you add one',
        ],
      },
      {
        heading: 'From recording to posted clip',
        paragraphs: [
          'Clip Network works from the stream recording (the VOD) once it is available on the channel, not from the live feed. That gives it the whole stream to pick from, and nothing is cut while the streamer is still live.',
          'Each clip shows its status while it is made (waiting, in progress, ready or needs attention), and each post shows where and when it went live. A clip is never uploaded twice to the same account, even when a post is retried.',
          'Follow the channel to have each new past broadcast picked up, or paste a single VOD link (twitch.tv/videos/…) to clip just that stream. Twitch clip links are not accepted: Clip Network starts from the full recording (to save an existing clip, see [Twitch clip to MP4](/guides/twitch-clip-to-mp4)). To see one recording go from VOD to finished post, follow the guide to [turn Twitch VOD into TikTok clips](/guides/twitch-vod-to-tiktok). The [stream clipping guide](/guides/what-is-stream-clipping) covers the whole workflow, and the [YouTube live stream clip maker](/youtube-live-clips) does the same job for YouTube. Moving from Eklipse? See the [Eklipse alternative](/eklipse-alternative) page.',
        ],
      },
      {
        heading: 'Nothing posts without a check',
        paragraphs: [
          'Every clip is scored out of 100 against the rules you set: topics it must mention, words it must avoid, no clickbait captions and no added logos. A clip that breaks a rule is blocked, and its page says which rule. By default clips also wait for a person on your team to approve them.',
        ],
      },
    ],
    faqs: [
      { q: 'Can Clip Network make clips from any Twitch channel?', a: 'It clips the recordings it finds on the channels you add. Only clip channels whose owner lets you: many streamers run clipping programs and say which content may be reposted.' },
      { q: 'Does it clip Twitch streams while they are live?', a: 'No. It works from the stream recording once it is on the channel, so it can choose from the whole stream.' },
      { q: 'Is there a free plan?', a: `Yes. ${PLAN_LINE}` },
      { q: 'Where can the clips be posted?', a: `To connected ${POSTS_TO} accounts, at once or on a schedule, after approval.` },
      { q: 'Can I download the clips as MP4?', a: `Yes. Every clip Clip Network makes from a Twitch VOD can be downloaded as an MP4. Paid plans add no watermark, and neither do ${FREE.hdClips} clips a month on Free. It does not convert existing Twitch clip links; the Twitch clip to MP4 guide covers those.` },
    ],
    related: ['/guides/twitch-vod-to-tiktok', '/guides/twitch-clip-to-mp4', '/auto-clipper', '/kick-vod-clipper'],
    updated: UPDATED,
  },
  {
    path: '/kick-clips-to-tiktok',
    title: 'Kick clips to TikTok: clip Kick streams and post them',
    description: 'Turn Kick stream recordings into captioned vertical clips and post them to TikTok, YouTube Shorts and Instagram Reels after a brand check and your approval.',
    label: 'Kick',
    h1: 'Kick clips to TikTok, Shorts and Reels',
    answer: `To turn Kick streams into TikToks with Clip Network, add the Kick channel, let it suggest the best moments from each new recording (or pick them yourself), and approve the captioned vertical clips it makes. Approved clips go to the TikTok inbox of the account you connected, where you finish the post in the TikTok app, and straight to YouTube Shorts, Instagram Reels, Facebook Reels and X if you connect those too.`,
    steps: [
      { name: 'Add the Kick channel', text: 'Paste the Kick channel link on the Creators page and set the framing, captions and brand rules for that streamer.' },
      SHARED_STEPS.pick,
      SHARED_STEPS.make,
      { name: 'Connect TikTok and approve', text: 'Connect the TikTok account once on the Social accounts page (you sign in on TikTok, so Clip Network never sees the password). Approved clips are sent to its TikTok inbox, when you send them or at the time you schedule, and you finish the post in the TikTok app.' },
    ],
    blocks: [
      {
        heading: 'One place for Kick, Twitch and YouTube',
        paragraphs: [
          'Streamers often go live on more than one platform. Clip Network treats a Kick channel like any other creator: the same framing, caption styles, brand rules and approval queue, and the same posting rules deciding which social accounts each creator’s clips go to.',
          'Have one past stream to clip? Paste its link into the [Kick VOD clipper](/kick-vod-clipper) and download the clips as MP4s or post them.',
        ],
      },
      {
        heading: 'Posting rules instead of downloads',
        paragraphs: [
          'There is no downloading a clip, re-uploading it and typing the caption again for every account. Posting rules send each creator’s approved clips to the accounts you choose, and a clip is never posted twice to the same account.',
        ],
        bullets: [
          `Posts to ${POSTS_TO}`,
          'Post at once or on a schedule',
          'Autopilot can approve clips that pass every check; flagged clips always wait for a person',
        ],
      },
    ],
    faqs: [
      { q: 'Do I need Kick’s own clip button?', a: 'No. Clip Network works from the full stream recording on the Kick channel, so you are not limited to clips viewers made during the stream.' },
      { q: 'Does it post to TikTok automatically?', a: 'It sends approved clips to the connected account’s TikTok inbox, where you finish the post in the TikTok app. Approval is manual by default; turn on Autopilot to approve clips that pass your brand rules.' },
      { q: 'Can I clip someone else’s Kick stream?', a: 'Only with the streamer’s permission. Many streamers run clipping programs with rules about what may be posted; put those rules into Clip Network’s brand checks.' },
      { q: 'How much does it cost?', a: PLAN_LINE },
    ],
    related: ['/twitch-clip-maker', '/auto-post-clips', '/guides/how-to-clip-kick-streams-for-tiktok', '/clipping-campaigns'],
    updated: UPDATED,
  },
  {
    path: '/youtube-live-clips',
    title: 'YouTube Shorts maker for streams and long videos',
    description: 'Clip Network cuts YouTube live streams and long videos into captioned vertical Shorts with sound effects, checks your brand rules and posts approved clips to YouTube Shorts, TikTok and Reels.',
    label: 'YouTube',
    h1: 'YouTube Shorts maker for streams and long videos',
    answer: `Clip Network is a YouTube Shorts maker that turns stream recordings and long videos into captioned vertical Shorts. Add the YouTube channel; for each new recording it suggests the best moments (or you choose them), adds word-by-word captions and sound effects, checks your brand rules and posts the clips you approve to YouTube Shorts and to TikTok, Instagram Reels, Facebook Reels and X.`,
    steps: [SHARED_STEPS.add, SHARED_STEPS.pick, SHARED_STEPS.make, SHARED_STEPS.approve],
    blocks: [
      {
        heading: 'Streams, podcasts and long videos',
        paragraphs: [
          'Anything long on the channel can become clips: a replay of a live stream, a podcast episode, a long talk. You can also paste a single replay link to clip just that video.',
          `Your plan sets how many hours of recordings are checked each month and the longest recording clipped in one go: ${FREE.maxRunHours} hour on Free, up to ${ENTERPRISE.maxRecordingHours} hours on Enterprise.`,
        ],
      },
      {
        heading: 'Captions people can read with the sound off',
        paragraphs: [
          'Many Shorts are watched muted at first. Captions appear in time with each spoken word, in one of more than 50 editing styles, and sound effects land on the cuts for viewers who turn the sound on.',
          'The steps are the same as for any stream, and the [stream clipping guide](/guides/what-is-stream-clipping) walks through one recording from start to finish. Clipping on other platforms too? See the [Twitch clip maker](/twitch-clip-maker) or [how to clip Kick streams for TikTok](/guides/how-to-clip-kick-streams-for-tiktok).',
        ],
      },
    ],
    faqs: [
      { q: 'Can it post the clips back to the same YouTube channel as Shorts?', a: 'Yes, if you connect that YouTube account on the Social accounts page. Clips can post to several accounts at once.' },
      { q: 'What formats can it make?', a: 'Vertical 9:16 for Shorts, TikTok and Reels, plus square 1:1, portrait 4:5 and landscape 16:9.' },
      { q: 'Is there a free plan?', a: PLAN_LINE },
    ],
    related: ['/twitch-clip-maker', '/kick-clips-to-tiktok', '/guides/youtube-shorts-size', '/guides/what-is-stream-clipping'],
    updated: UPDATED,
  },
  {
    path: '/clipping-agency-software',
    title: 'Clipping agency software: brand rules and one approval queue',
    description: 'Software for clipping agencies: manage many creators and social accounts in one workspace, enforce each client’s brand rules, approve clips as a team and post to TikTok, Shorts and Reels.',
    label: 'Agencies',
    h1: 'Software for clipping agencies',
    answer: `Clip Network is clipping agency software: one workspace holds every creator you clip and every social account you post to (up to ${PRO.maxCreators} creators on Pro and ${ENTERPRISE.maxCreators} on Enterprise). Each creator has its own brand rules and posting rules, every clip is scored against those rules before it can post, and your team approves clips in one queue with roles for owners, admins, members and viewers.`,
    steps: [
      { name: 'Add each client’s channels', text: 'Add every creator you clip from Twitch, YouTube or Kick, each with its own framing, caption style and brand rules.' },
      { name: 'Connect the posting accounts', text: 'Connect the TikTok, YouTube, Instagram, Facebook and X accounts you post to, and set which creators each account posts clips from.' },
      { name: 'Invite the team', text: 'Invite editors and reviewers as owners, admins, members or viewers; members can approve clips, viewers can only look.' },
      { name: 'Review in one queue', text: 'Clips from every creator land in one approval queue with their brand-check score. Approve, reject, or let Autopilot handle clips that pass.' },
    ],
    blocks: [
      {
        heading: 'Every client’s rules, enforced',
        figure: FIGURES.queue,
        paragraphs: [
          'Clipping programs come with rules: topics each clip must mention, words that are off limits, no clickbait, no logos. Put them on the creator, and each clip is scored out of 100 against them. A clip that breaks a rule cannot post, and its page says which rule, so an editor can fix it.',
        ],
      },
      {
        heading: 'A record of who did what',
        paragraphs: [
          'Each clip keeps its status, its score and where and when it was posted, and the workspace keeps a history of who approved what. When a client asks what went out, the answer is on the Clips page.',
          'The [clip approval workflow](/guides/clip-approval-workflow) guide follows one flagged clip from editor to reviewer to publisher, and the [clipping campaign rules checklist](/guides/clipping-campaign-rules-checklist) covers what to agree with each client first. Once clips are approved, you can [auto post clips](/auto-post-clips) to each client’s accounts. New to clipping? Start with the [stream clipping guide](/guides/what-is-stream-clipping), and if a client asks how you compare with other agencies, [what is a clipping agency](/guides/what-is-a-clipping-agency) covers the questions they will ask.',
        ],
        bullets: [
          'Team roles: owner, admin, member, viewer',
          'Posting rules per creator and per account',
          'A clip is never posted twice to the same account',
          'An API for agencies with their own tools (Settings > API keys)',
        ],
      },
      {
        heading: 'Plans that fit an agency',
        paragraphs: [`Every paid plan has the same features, so an agency picks by volume. As a worked example, ${Math.round(PRO.monthlyAnalysisHours / 10)} clients streaming 10 hours a month each fit Pro’s ${PRO.monthlyAnalysisHours} recording hours, which comes to $${(PRO.priceMonthlyUsd / Math.round(PRO.monthlyAnalysisHours / 10)).toFixed(2)} per client a month before any yearly discount.`],
        table: PLAN_TABLE,
      },
    ],
    faqs: [
      { q: 'Can one workspace handle many clients?', a: `Yes. Pro holds up to ${PRO.maxCreators} creators and ${PRO.maxSocialAccounts} social accounts; Enterprise up to ${ENTERPRISE.maxCreators} of each.` },
      { q: 'Can clients review only their own clips?', a: 'Yes. Invite them with the Client role and pick their campaigns. A client sees only the clips made for those campaigns, and can approve them or send them back with a note. They do not see your other clients, creators, accounts or settings.' },
      { q: 'Does anything post without a person approving it?', a: 'Not by default. Autopilot is optional, and even with it on, clips flagged by a brand check always wait for a person.' },
      { q: 'Is there an API?', a: `Yes. Agencies with their own editing tools can send clips in through the API and use the same checks, approval and posting. API keys are under Settings > API keys: up to ${PRO.apiKeysAllowed} on Pro and ${ENTERPRISE.apiKeysAllowed} on Enterprise.` },
      { q: 'How much does clipping agency software cost per client?', a: `It depends on hours of footage, not seats. On Pro ($${PRO.priceMonthlyUsd}/month, ${PRO.monthlyAnalysisHours} recording hours), ${Math.round(PRO.monthlyAnalysisHours / 10)} clients with 10 hours of streams a month each come to about $${(PRO.priceMonthlyUsd / Math.round(PRO.monthlyAnalysisHours / 10)).toFixed(2)} per client.` },
    ],
    related: ['/guides/clip-approval-workflow', '/clipping-campaigns', '/guides/how-to-start-a-clipping-agency', '/guides/clipping-campaign-rules-checklist'],
    updated: SEO_REFRESH,
  },
  {
    path: '/clipping-campaigns',
    title: 'Clipping campaigns: how they work, pay and how to join',
    description: 'What a clipping campaign is, what it pays per 1,000 views, how to join one as a clipper, and how to run one with every clip checked against the brief before it posts.',
    label: 'Campaigns',
    h1: 'Clipping campaigns: how they work',
    answer: 'A clipping campaign pays for short clips of a creator, show or brand to be posted across TikTok, YouTube Shorts and Instagram Reels. Clip Network keeps a campaign on brand: every clip is scored out of 100 against the campaign’s rules (topics it must mention, words it must avoid, no clickbait captions, no added logos) and a clip that breaks a rule cannot post.',
    steps: [
      { name: 'Write the rules once', text: 'Set the campaign’s required topics, banned words, clickbait rule and logo rule on the creator or campaign.' },
      SHARED_STEPS.pick,
      { name: 'Every clip is scored', text: 'Each clip is checked against the rules and scored out of 100; clips that fail are held back with the reason shown.' },
      SHARED_STEPS.approve,
    ],
    blocks: [
      {
        heading: 'How a clipping campaign works',
        paragraphs: [
          'A clipping campaign has two sides. The creator, show or brand writes the brief: which content can be clipped, which platforms count, the rules every clip must follow and what it pays. Clippers, or a clipping agency, make the clips, post them on their own accounts and submit the posts to be counted.',
        ],
        ordered: [
          'The brief sets the source content, the platforms, the rules and the rate',
          'Clippers cut the best moments into vertical clips with captions',
          'Each clip is checked against the brief before it posts',
          'Posted clips are submitted, and views that follow the rules are paid',
        ],
        after: ['Most campaigns pay a rate per 1,000 views, with a minimum and maximum payout per clip. In November 2026 the most common listed rate across 707 live per-view campaigns on Content Rewards was exactly $1.00 per 1,000 views, and half were listed between $1.00 and $2.00 ([clipping pay rates](/guides/clipping-pay-rates) has the figures by platform and their sources). The [clipping pay calculator](/clipping-pay-calculator) shows what one clip earns, and [clipping websites that pay](/guides/clipping-websites-that-pay) lists where to find open campaigns.'],
        figure: FIGURES.brief,
      },
      {
        heading: 'How to join a clipping campaign',
        paragraphs: ['Joining is usually quick. Keeping your clips eligible for payment is the harder part:'],
        ordered: [
          'Find an open campaign. Many need no application: in one November 2026 count, 502 of 559 on the biggest marketplace did not. [Whop clipping campaigns](/guides/whop-clipping-campaigns) explains how that marketplace works.',
          'Read the brief before you clip anything: the rate, the minimum and maximum payout per clip, the platforms that count, and when it ends or runs out of budget.',
          'Connect or list the accounts you will post from, if the campaign asks for them.',
          'Make the clips from the content the campaign names, and check each one against the [campaign rules checklist](/guides/clipping-campaign-rules-checklist).',
          'Post, then submit each link the way the brief says, and keep your own list of what you sent.',
        ],
        after: ['First campaign? [How to become a clipper](/guides/how-to-start-clipping-for-free) starts from zero, with free tools.'],
      },
      {
        heading: 'What gets checked',
        paragraphs: ['The checks run before anything is posted:'],
        bullets: [
          'Required topics: the clip must mention at least one of them',
          'Banned words: any match blocks the clip',
          'Clickbait: misleading caption patterns are flagged',
          'Logos: blocked when the campaign does not allow added logos',
        ],
        figure: FIGURES.queue,
      },
      {
        heading: 'Speed without surprises',
        paragraphs: [
          'Autopilot approves clips that pass every check, at once or after a wait you choose, so a campaign can post steadily without someone watching the queue. Anything flagged still waits for a person.',
          'Clipping for campaigns on Whop? [Whop clipping campaigns](/guides/whop-clipping-campaigns) explains how they work, and [clipping pay rates](/guides/clipping-pay-rates) what they pay.',
        ],
      },
      {
        heading: 'Clip a campaign for free',
        paragraphs: [
          `Add the campaign’s creator as a channel and Clip Network clips each new recording, captions the clips and checks them against the campaign’s rules. The [free clipping tool](/free-clipping-tool) covers ${FREE.monthlyClipLimit} clips a month, ${FREE.hdClips} of them with no watermark, and the [auto clipper](/auto-clipper) clips every new stream without anyone starting it, on Starter and up.`,
        ],
      },
    ],
    faqs: [
      { q: 'What is a clipping campaign?', a: 'A campaign where a creator, show or brand pays for short clips of its content to be posted across short-video platforms, often paid by views. The guide on campaign rules covers what to agree before it starts.' },
      { q: 'How do clipping campaigns pay?', a: 'Most pay a rate per 1,000 views on each posted clip, counting only views on clips that follow the brief, with a minimum and maximum payout per clip. In November 2026 the most common listed rate on Content Rewards was $1.00 per 1,000 views. The clipping pay calculator shows what one clip earns.' },
      { q: 'Where can I find clipping campaigns?', a: 'Campaign marketplaces such as Whop Content Rewards list open campaigns with their rates, platforms and rules. The guide to clipping websites that pay compares where to find them.' },
      { q: 'How do I join a clipping campaign?', a: 'Pick an open campaign on a marketplace or from a creator, read its brief, make clips from the content it names, post them on your own accounts and submit the links. Many campaigns need no application.' },
      { q: 'Can different campaigns have different rules?', a: 'Yes. Rules are set per creator or campaign, and every clip is checked against the rules of the creator it came from.' },
      { q: 'Can I clip a campaign for free?', a: `Yes. Clip Network’s Free plan includes ${FREE.monthlyClipLimit} clips a month, ${FREE.hdClips} of them with no watermark, with the campaign’s rules checked on every clip. ${PLAN_LINE}` },
    ],
    related: ['/guides/clipping-campaign-rules-checklist', '/guides/clipping-websites-that-pay', '/guides/how-to-start-clipping-for-free', '/clipping-agency-software'],
    updated: SEARCH_DATA_REFRESH,
  },
  {
    path: '/auto-post-clips',
    title: 'Auto-post clips to TikTok, YouTube Shorts and Instagram Reels',
    description: 'Post approved clips to TikTok, YouTube Shorts, Instagram Reels, Facebook Reels and X automatically, at once or on a schedule, with brand checks and an approval step first.',
    label: 'Posting',
    h1: 'Auto-post clips to TikTok, Shorts and Reels',
    answer: `Clip Network posts approved clips to ${POSTS_TO} for you. Connect each account once, set posting rules for which creators’ clips go where, and approved clips post at once or on a schedule. Approval is manual by default; Autopilot can approve clips that pass every brand check, while flagged clips always wait for a person.`,
    steps: [
      { name: 'Connect the accounts', text: 'Connect TikTok, YouTube, Instagram, Facebook and X on the Social accounts page. You sign in on each platform, and the connection is stored encrypted.' },
      { name: 'Set posting rules', text: 'Choose which creators each account posts clips from. With one creator and one account, clips go there automatically.' },
      { name: 'Choose approval or Autopilot', text: 'Approve clips yourself, or turn on Autopilot to approve clips that pass every check, at once or after a wait you choose.' },
      { name: 'Post now or on a schedule', text: 'Approved clips post at once or at the times you schedule, and each post shows where and when it went live.' },
    ],
    blocks: [
      {
        heading: 'Safe to leave running',
        paragraphs: [
          'A clip is never uploaded twice to the same account, even when a post is retried. Each social account can be left out of Autopilot, so a client’s main account can always need a person while other accounts post on their own.',
          'TikTok works differently: approved TikTok clips are sent to the account’s TikTok inbox, when you send them or at the scheduled time, and you finish the post in the TikTok app.',
          'Deciding who approves before anything posts? The [clip approval workflow](/guides/clip-approval-workflow) guide shows a flagged clip moving from editor to reviewer to publisher, and [clipping agency software](/clipping-agency-software) covers posting for many clients. The [stream clipping guide](/guides/what-is-stream-clipping) puts posting in the context of the whole workflow.',
        ],
      },
      {
        heading: 'Works with clips from anywhere',
        paragraphs: [
          'Clips made in Clip Network from Twitch, YouTube and Kick recordings post this way, and agencies with their own editing tools can send clips in through the API (Settings > API keys) and use the same checks, approval and posting.',
        ],
      },
    ],
    faqs: [
      { q: 'Which platforms can it post to?', a: `${POSTS_TO}.` },
      { q: 'Do you see my social media passwords?', a: 'No. You sign in on each platform when you connect it, and the connection is stored encrypted and never shown in the browser.' },
      { q: 'Can I schedule posts?', a: 'Yes, on Starter and up. On Free, a clip posts as soon as you approve it.' },
    ],
    related: ['/guides/clip-approval-workflow', '/clipping-agency-software', '/kick-clips-to-tiktok', '/twitch-clip-maker'],
    updated: UPDATED,
  },
  {
    path: '/ai-clipping-tool',
    title: 'AI clipping tool for Twitch, YouTube and Kick',
    description: `An AI clipping tool and AI clipper for Twitch, YouTube and Kick: AI picks the best moments in each stream, captions them and posts them. Free for ${FREE.monthlyClipLimit} clips a month.`,
    label: 'AI clipping',
    h1: 'AI clipping tool for streams',
    answer: `Clip Network is an AI video clipping tool for stream recordings and long videos. Clipping starts after a recording is available. AI reads the transcript of each new recording on the Twitch, YouTube and Kick channels you add, picks the moments most likely to work as short clips, and cuts them to vertical video with word-by-word captions and sound effects. Paid plans add no watermark, and Free has ${FREE.hdClips} clips a month without one. The Free plan includes ${FREE.monthlyClipLimit} clips a month, and the clips you approve post to ${POSTS_TO}.`,
    steps: [SHARED_STEPS.add, SHARED_STEPS.pick, SHARED_STEPS.make, SHARED_STEPS.approve],
    blocks: [
      {
        heading: 'How the AI picks moments',
        paragraphs: [
          'Each recording is transcribed, then language models score the candidate moments: a quick pass shortlists them, a stronger model reads each one with the conversation around it to choose where the clip should start (the setup) and end (the payoff), and the best moments are compared against each other. You see the suggestions with their timestamps and can keep, trim or replace any of them.',
        ],
        figure: FIGURES.queue,
      },
      {
        heading: 'What is free',
        paragraphs: [
          `The Free plan includes ${FREE.monthlyClipLimit} clips a month, ${FREE.monthlyAnalysisHours} hours of recordings checked a month, ${FREE.maxCreators} creators and ${FREE.maxSocialAccounts} social account, with captions, sound effects, brand checks, approval and posting included. No card is needed to start.`,
          `Paid plans add no logo or watermark. On Free, ${FREE.hdClips} clips a month have none and the rest carry a small Clip Network mark.`,
        ],
        bullets: [
          'AI moment picking from the full stream recording',
          `Captions timed to each spoken word, in ${FREE.editingStyles?.length} editing styles`,
          'Vertical 9:16, square 1:1, portrait 4:5 and landscape 16:9',
          'Brand rule checks before anything posts',
          `Posting to ${POSTS_TO}`,
        ],
      },
      {
        heading: 'Built for streams, not just uploads',
        paragraphs: [
          'Many AI clipping tools start from a single video you upload. On a paid plan, Clip Network watches the channels you add, so every new stream recording is clipped without uploading anything, and posting rules send each creator’s approved clips to the right accounts automatically.',
          'Accepted inputs: Twitch, YouTube and Kick channels; single Twitch VOD, YouTube video and Kick VOD links; and long-video links from Google Drive, Dropbox or a direct MP4. To try it at no cost, see the [free AI clipping tool](/free-clipping-tool). To clip every new stream without starting each one, see the [auto clipper](/auto-clipper). The [stream clipping guide](/guides/what-is-stream-clipping) explains the workflow these tools automate.',
        ],
      },
      {
        heading: 'When you need more',
        paragraphs: ['Free makes clips from links you paste. Starter and up also clip new streams automatically, with Autopilot and scheduled posts:'],
        table: PLAN_TABLE,
      },
    ],
    faqs: [
      { q: 'Is there a free AI clipping tool with no watermark?', a: `Yes. Clip Network’s Free plan includes ${FREE.monthlyClipLimit} AI-picked clips a month, ${FREE.hdClips} of them in full HD with no watermark. Paid plans add no watermark at all.` },
      { q: 'How does the AI choose clips?', a: 'It transcribes the recording, and language models score candidate moments, choose a start and end for each, and compare the best ones. You can keep, trim or replace any suggestion.' },
      { q: 'Can it clip automatically?', a: 'Yes, on Starter and up. Every new recording on the channels you add is clipped, and Autopilot can approve and post the clips that pass your brand rules. Clips flagged by a check always wait for a person.' },
      { q: 'Which streams does it work with?', a: 'Twitch, YouTube and Kick recordings, plus any single replay link you paste. It clips recordings, not the live feed.' },
    ],
    related: ['/free-clipping-tool', '/auto-clipper', '/twitch-clip-maker', '/vs-opusclip'],
    updated: SEO_REFRESH,
  },
  {
    path: '/free-clipping-tool',
    title: `Free AI clipping tool: ${FREE.hdClips} clips with no watermark`,
    description: `Free AI clipping: ${FREE.monthlyClipLimit} captioned vertical clips a month from Twitch, YouTube and Kick videos, ${FREE.hdClips} in full HD with no watermark. Download the MP4 or post it. No card needed.`,
    label: 'Free',
    h1: `Free AI clipping tool, ${FREE.hdClips} clips a month with no watermark`,
    answer: `Clip Network is free clipping software with a free plan: ${FREE.monthlyClipLimit} AI-picked clips a month from Twitch, YouTube and Kick streams, with word-by-word captions, sound effects, brand checks and posting to ${POSTS_TO}. Each month ${FREE.hdClips} of those clips can be saved in full HD with no watermark; the rest are in standard quality with a small Clip Network mark. No card is needed to start.`,
    steps: [SHARED_STEPS.add, SHARED_STEPS.pick, SHARED_STEPS.make, SHARED_STEPS.approve],
    blocks: [
      {
        heading: 'What the free plan includes',
        paragraphs: ['Free clips are picked, cut and captioned by the same engine as paid ones. You start each one by pasting a link or uploading a file:'],
        bullets: [
          `${FREE.monthlyClipLimit} clips a month`,
          `${FREE.monthlyAnalysisHours} hours of recordings checked a month, ${FREE.maxRunHours} hour at a time`,
          `${FREE.maxCreators} creators and ${FREE.maxSocialAccounts} social account`,
          `AI moment picking, word-by-word captions in ${FREE.editingStyles?.length} editing styles, sound effects`,
          'Vertical 9:16, square 1:1, portrait 4:5 and landscape 16:9',
          'Brand rule checks, the approval queue and posting',
          `${FREE.hdClips} clips a month in full HD (1080 × 1920) with no watermark, and you choose which`,
          'The rest in standard quality (540 × 960) with a small Clip Network mark',
        ],
      },
      {
        heading: 'Which clips have no watermark',
        paragraphs: [
          `Many free clipping tools stamp their logo on every clip until you pay. On Clip Network’s Free plan you choose ${FREE.hdClips} clips a month to save or post in full HD with no watermark. The others carry a small Clip Network mark in the top left corner. On paid plans no clip has one.`,
          'It works the same whether you download the MP4 or publish from Clip Network, and a download needs no connected social account. Some competitors watermark free exports: [Clip Network vs OpusClip](/vs-opusclip) compares the two free plans side by side, and the [Eklipse alternative](/eklipse-alternative) page covers what changed when Eklipse ended its free clipping plan.',
        ],
      },
      {
        heading: 'Free clipping tools compared',
        paragraphs: [`How Clip Network’s free plan compares with the free plans of OpusClip, Klap and Submagic: what you can export for free, whether it is watermarked, and whether Twitch and Kick streams work. Each tool was checked against its own pages; [Clip Network vs OpusClip](/vs-opusclip) has the full comparison.`],
        table: FREE_PLANS_TABLE,
        figure: FIGURES.queue,
      },
      {
        heading: 'When free is not enough',
        paragraphs: [
          `The cheapest paid plan is Starter at $${STARTER.priceMonthlyUsd} a month for ${STARTER.monthlyClipLimit} clips and ${STARTER.maxCreators} creators, and you can cancel any time. Every plan’s limits are in the table below.`,
          'If you want every new stream clipped without starting each one, the [auto clipper](/auto-clipper) page explains auto-clip. The [stream clipping guide](/guides/what-is-stream-clipping) covers the workflow from recording to posted clip.',
        ],
        table: PLAN_TABLE,
      },
    ],
    faqs: [
      { q: 'Is there a free AI clipping tool with no watermark?', a: `Yes. Clip Network’s Free plan includes ${FREE.monthlyClipLimit} AI-picked clips a month, ${FREE.hdClips} of them in full HD with no watermark. Paid plans add none to any clip.` },
      { q: 'Is there a free clipping service?', a: `Clip Network is free clipping software rather than a team of editors: AI picks the moments and makes the clips, and you approve them. The Free plan includes ${FREE.monthlyClipLimit} clips a month. If you want people to clip for you, a clipping agency does that, and many agencies use software like this.` },
      { q: 'Is there a free clipping AI for YouTube videos?', a: `Yes. Paste a YouTube video or live replay link and AI suggests the moments, cuts them to vertical video and captions them. YouTube, Twitch and Kick clips share the same ${FREE.monthlyClipLimit} free clips a month.` },
      { q: 'What resolution are free clips?', a: `${FREE.hdClips} clips a month can be saved or posted in full HD, 1080 × 1920 pixels for a vertical clip. The rest are 540 × 960. On paid plans every clip is in full HD.` },
      { q: 'Do I need a card for the free plan?', a: 'No. Create a workspace and start clipping; you only add payment details if you upgrade.' },
      { q: 'What is the cheapest paid plan?', a: `Starter, at $${STARTER.priceMonthlyUsd} a month for ${STARTER.monthlyClipLimit} clips and ${STARTER.maxCreators} creators.` },
      { q: 'Can free clips be posted automatically?', a: `On Free you connect ${FREE.maxSocialAccounts} social account, and a clip posts there as soon as you approve it. Scheduled posts and Autopilot start with Starter.` },
    ],
    related: ['/guides/how-to-start-clipping-for-free', '/moment-finder', '/clipping-campaigns', '/vs-opusclip'],
    updated: SEARCH_DATA_REFRESH,
  },
  {
    path: '/auto-clipper',
    title: 'Auto clipper: automatic clip maker for Twitch, Kick and YouTube',
    description: 'Automatic clip maker and auto clipping software for Twitch, YouTube and Kick: turn on auto-clip and every new stream recording is clipped, captioned, checked and queued or posted. Nothing to upload.',
    label: 'Stream clipping hub',
    h1: 'Auto clipper and clipping software for streams',
    answer: `Clip Network is an auto clipper, automatic clip maker and AI stream clipper: switch on “Auto-clip my next stream” for a channel and every new Twitch, YouTube or Kick recording is clipped automatically. AI picks the moments, each clip is captioned and checked against your brand rules, and clips wait for approval or, with Autopilot on, post themselves to ${POSTS_TO}. Auto-clip and Autopilot come with Starter and up.`,
    steps: [
      { name: 'Add the channel', text: 'Add the creator’s Twitch, YouTube or Kick channel with its framing, caption style and brand rules.' },
      { name: 'Turn on auto-clip', text: 'Switch on “Auto-clip my next stream”. From then on each new recording on the channel is clipped without anyone starting it.' },
      SHARED_STEPS.make,
      { name: 'Approve or let Autopilot post', text: 'Approve clips in the queue, or turn on Autopilot to approve the ones that pass every check, at once or after a wait you choose.' },
    ],
    blocks: [
      {
        heading: 'Nothing to upload',
        paragraphs: [
          'Auto clipping works from the channel, not from files. Clip Network notices each new recording once it is on the channel, picks the moments, and makes the clips. Recordings from before you switched auto-clip on are listed but not clipped unless you ask.',
          'Videos under 3 minutes, such as YouTube Shorts, are skipped by default because they are short already. Switch on “Clip Shorts too” for a channel to clip those as well.',
        ],
        figure: FIGURES.autoClip,
      },
      {
        heading: 'Automatic, but never careless',
        paragraphs: [
          'Every automatic clip is scored out of 100 against the creator’s brand rules. Clips that break a rule are held back with the reason shown, and flagged clips always wait for a person, even with Autopilot on. A clip is never posted twice to the same account.',
          'Auto clipping is one part of the [AI clipping tool](/ai-clipping-tool), and the [stream clipping guide](/guides/what-is-stream-clipping) explains the steps it automates. Clipping a broadcast while it is still live is [being tested](/live-clipping). Comparing tools for recurring streams? [Clip Network vs OpusClip](/vs-opusclip) covers channel monitoring against link-by-link imports.',
        ],
      },
      {
        heading: 'Fits a plan’s limits',
        paragraphs: ['Auto clipping counts towards your plan’s monthly clips and recording hours. Each plan’s limits:'],
        table: PLAN_TABLE,
      },
    ],
    faqs: [
      { q: 'What is an auto clipper?', a: 'A tool that makes short clips from long videos or streams without you choosing each moment. Clip Network does it for every new recording on the channels you watch.' },
      { q: 'Is there a free automatic clip maker?', a: `Clip Network’s Free plan makes ${FREE.monthlyClipLimit} clips a month from links you paste, with AI picking the moments, ${FREE.hdClips} of them in full HD with no watermark. Clipping every new stream by itself starts with Starter at $${STARTER.priceMonthlyUsd} a month.` },
      { q: 'What is a stream clipper?', a: 'A tool that cuts the best moments of a live stream’s recording into short clips. Clip Network is an AI stream clipper for Twitch, YouTube and Kick: AI picks the moments, captions them and checks them against your rules before they post.' },
      { q: 'Can it auto clip Twitch streams?', a: 'Yes, on Starter and up. Add the Twitch channel and switch on auto-clip, and each new stream recording (VOD) is clipped automatically once Twitch makes it available. The same works for YouTube and Kick.' },
      { q: 'Does it clip streams while they are live?', a: 'No. It clips each recording once it is on the channel, so it can choose from the whole stream. Clipping YouTube broadcasts while they are live is in testing.' },
      { q: 'Can auto clips post on their own?', a: 'Yes, with Autopilot on (Starter and up). Clips that pass every brand check are approved and posted; flagged clips always wait for a person.' },
      { q: 'What is the best clipping software for streams?', a: 'It depends on where the footage comes from. For Twitch, YouTube and Kick streams you clip every week, software that follows the channel and auto clips each recording saves the most time; for single videos you edit heavily, an editor-first tool fits better. The Opus Clip alternative page compares the main options with sources.' },
      { q: 'Is this the same as game clipping software?', a: 'No. Game clipping software records the last few minutes on your own PC when you press a key. Clip Network works from the stream recording on Twitch, YouTube or Kick after the stream, so it can clip channels you manage without running anything on the streamer’s computer.' },
    ],
    related: ['/ai-clipping-tool', '/vs-opusclip', '/auto-post-clips', '/guides/what-is-stream-clipping'],
    updated: SEARCH_DATA_REFRESH,
    hub: [
      { label: 'Clip by platform', paths: ['/twitch-clip-maker', '/kick-vod-clipper', '/kick-clips-to-tiktok', '/youtube-clip-maker', '/youtube-live-clips', '/live-clipping'] },
      { label: 'Learn the workflow', paths: ['/guides/what-is-stream-clipping', '/guides/twitch-vod-to-tiktok', '/guides/how-to-clip-a-youtube-video', '/guides/how-to-clip-kick-streams-for-tiktok', '/guides/twitch-clip-to-mp4', '/guides/youtube-shorts-size'] },
      { label: 'Review and post', paths: ['/guides/clip-approval-workflow', '/auto-post-clips', '/clipping-campaigns', '/clipping-agency-software'] },
      { label: 'Compare tools', paths: ['/opus-clip-alternative', '/vs-opusclip', '/eklipse-alternative', '/reap-alternative', '/klap-alternative', '/submagic-alternative', '/vizard-alternative', '/free-clipping-tool'] },
      { label: 'Clip for money', paths: ['/guides/clipping-websites-that-pay', '/guides/how-to-make-money-clipping', '/guides/clipping-pay-rates', '/clipping-pay-calculator'] },
    ],
  },
  {
    path: '/vs-opusclip',
    comparison: true,
    title: 'Clip Network vs OpusClip for Twitch, Kick and YouTube streams',
    description: 'Clip Network and OpusClip compared head to head for streams: on Twitch imports, free limits, watermarks, editing and publishing, plus Klap and Submagic.',
    disclosure: `Clip Network publishes this page and makes one of the tools compared. It is based on each product’s public pricing and help documentation: OpusClip checked ${COMPARISON_CHECKED_LABEL}, Klap and Submagic ${ALTERNATIVES_CHECKED_LABEL}. OpusClip, Klap and Submagic are trademarks of their owners; Clip Network is not affiliated with them. We have not run a side-by-side test of output quality or speed, so the page makes no claims about either.`,
    label: 'Comparison',
    h1: 'Clip Network vs OpusClip',
    answer: `Choose Clip Network if you regularly clip Twitch, YouTube or Kick recordings and want campaign rules and an approval step before anything is published. Choose OpusClip if you want to prompt for specific moments, edit clips in a timeline, or repurpose many kinds of video beyond streams. Both turn long videos into captioned vertical clips, and OpusClip’s Pro plan also accepts Twitch links.`,
    steps: [
      { name: 'Pick one recording', text: 'Use a stream or long video you have permission to clip, one that represents a normal week of work.' },
      { name: 'Clip it in both tools', text: 'Generate vertical clips from the same recording and compare the moments chosen, the captions and the framing.' },
      { name: 'Review before publishing', text: 'Correct a caption, check a clip that breaks one of your rules, and see what each tool needs from you before the clip goes out.' },
      { name: 'Price your real month', text: 'Count recording hours, finished clips, seats and destinations, then check the plan each tool needs for that month.' },
    ],
    blocks: [
      {
        heading: 'Quick verdict',
        paragraphs: [
          'These tools start from different jobs. Clip Network is built around a recurring stream workflow: follow the channels you clip, process each new recording once it is available, check clips against campaign rules, and approve before publishing. OpusClip is built around repurposing a video you bring to it: it accepts many link sources and uploads, lets you prompt for the moment you want, and offers more editing on its paid plans.',
          'For a streamer, clipper or agency working through the same channels every week, Clip Network fits the routine. For a creator turning podcasts, webinars or one-off videos into polished shorts, OpusClip’s editing tools are the stronger fit.',
        ],
      },
      {
        heading: 'Pricing and features at a glance',
        paragraphs: [
          `US dollar prices on monthly billing, checked ${COMPARISON_CHECKED_LABEL}. The two products count allowances in different units, so compare them against your own month of footage rather than treating a credit as a finished clip.`,
        ],
        table: {
          caption: 'Clip Network and OpusClip plans and workflow compared',
          columns: ['What to compare', 'Clip Network', 'OpusClip'],
          rows: [
            ['Recurring recordings', 'On Starter and up, follow Twitch, YouTube and Kick channels. Each new recording is picked up once it is available.', 'Automatic import from a verified YouTube account on Starter and Pro. Other sources are imported link by link.'],
            ['Twitch', 'Follow the channel, or paste a past broadcast (VOD) link. Any plan.', 'Twitch link import on Pro and Business.'],
            ['Free plan', `$0. ${FREE.monthlyClipLimit} clips and ${FREE.monthlyAnalysisHours} hours of footage analyzed per month. Clips ${FREE.maxRunHours} hour of a recording at a time.`, '$0. 60 credits per month. Imports from YouTube and local files.'],
            ['Free exports', `${FREE.hdClips} clips a month in full HD with no watermark, the rest in standard quality with one. Download or publish.`, 'Watermarked. Exports available for three days.'],
            ['Entry paid plan', `Starter, $${STARTER.priceMonthlyUsd}/month: ${STARTER.monthlyClipLimit} clips and ${STARTER.monthlyAnalysisHours} analysis hours. Recordings up to ${STARTER.maxRecordingHours} hours.`, 'Starter, $15/month: 150 credits, no watermark, posting to Shorts, TikTok and Instagram.'],
            ['Pro', `$${PRO.priceMonthlyUsd}/month: ${PRO.monthlyClipLimit} clips and ${PRO.monthlyAnalysisHours} analysis hours. Recordings up to ${PRO.maxRecordingHours} hours, ${PRO.maxCreators} creators.`, '$29/month: 300 credits, two seats (up to four with add-on packs), scheduler, prompt to clip, Premiere Pro and DaVinci Resolve export.'],
            ['Editing', 'Word-by-word captions you can correct, more than 50 editing styles, four aspect ratios, sound effects, and an XML timeline for Premiere Pro or DaVinci Resolve.', 'AI captions and reframing on every plan. Pro lists prompt to clip, topic search, motion graphics and B-roll.'],
            ['Review and publishing', 'Manual approval by default. Optional Autopilot for clips that pass every check. Flagged clips wait for a person.', 'Starter posts to Shorts, TikTok and Instagram. Pro adds more destinations and a scheduler.'],
          ],
          note: `Checked ${COMPARISON_CHECKED_LABEL}. Prices are in US dollars on monthly billing; taxes may be added at checkout. OpusClip also lists annual billing and a custom Business plan. Plans change, so check both pricing pages before you buy.`,
          sources: [
            { href: '/pricing', label: 'Clip Network pricing' },
            { href: '/docs', label: 'Clip Network help guide' },
            { href: 'https://www.opus.pro/pricing', label: 'OpusClip pricing and feature matrix' },
            { href: 'https://help.opus.pro/docs/article/plans-and-credits', label: 'OpusClip plans and credits' },
            { href: 'https://help.opus.pro/docs/article/video-sources-supported', label: 'OpusClip supported video sources' },
          ],
        },
        cta: 'Try one recording free',
      },
      {
        heading: 'Free plans compared',
        paragraphs: [`If you are weighing more than two tools, start with the [Opus Clip alternatives for streams](/opus-clip-alternative). Here are the free plans and stream support of Clip Network, OpusClip, [Klap](/klap-alternative) and [Submagic](/submagic-alternative) side by side. OpusClip checked ${COMPARISON_CHECKED_LABEL}; Klap and Submagic checked ${ALTERNATIVES_CHECKED_LABEL}, against each product’s own pages.`],
        table: FREE_PLANS_TABLE,
      },
      {
        heading: 'Which tool fits',
        paragraphs: ['Match the tool to where your footage comes from and who has to sign off:'],
        bullets: [
          'Twitch, Kick or YouTube streams every week, free exports, rules and approval: Clip Network',
          'Single YouTube videos or uploads, many caption languages, posting to LinkedIn: Klap (see the [Klap alternative](/klap-alternative) page)',
          'Captioning and polishing short videos you already have: Submagic (see the [Submagic alternative](/submagic-alternative) page)',
          'Prompting for one moment and finishing in a timeline editor: OpusClip on its paid plans',
        ],
        after: [
          'The Klap and Submagic pages compare each with Clip Network in detail, with sources. For what Clip Network’s free plan includes, see the [free AI clipping tool](/free-clipping-tool).',
        ],
      },
      {
        heading: 'Credits versus clips and analysis hours',
        paragraphs: [
          'OpusClip meters processing in credits. Its help center describes the monthly allowance in processing minutes: 60 on Free, 150 on Starter and 300 on Pro, with Pro packs adding more.',
          `Clip Network meters two things: finished clips and hours of footage analyzed. A month on Starter covers ${STARTER.monthlyClipLimit} clips and ${STARTER.monthlyAnalysisHours} hours of recordings. A long stream uses analysis hours, and only the clips you make count against the clip limit.`,
          `To compare, take a typical month. Twelve three-hour streams is 36 hours of footage. If you want five clips from each, that is 60 clips. On Clip Network that fits Starter (${STARTER.monthlyAnalysisHours} hours, ${STARTER.monthlyClipLimit} clips). On OpusClip, check how many credits 36 hours of footage would use against each plan’s allowance, and whether you would need extra packs.`,
        ],
      },
      {
        heading: 'Twitch, YouTube and Kick inputs',
        paragraphs: [
          'OpusClip documents Twitch link import on its Pro and Business plans, along with Kick and many other sources such as Zoom, Vimeo and Google Drive. That is an individual import: you paste each video link and OpusClip processes it. Its automatic import works from a verified YouTube account, on Starter and above.',
          'Clip Network works the other way around. You add a Twitch, YouTube or Kick channel once, and each new recording on it is listed when it becomes available; with auto-clip on, it is clipped without anyone starting it. You can also paste a single past broadcast, YouTube video or Kick VOD link on any plan. Clip Network does not clip the live feed, and it does not take Twitch clip links.',
          'If most of your footage is YouTube, both tools can bring it in automatically. If it is Twitch or Kick and arrives every week, the difference is between pasting each link and following the channel. The [YouTube live stream clip maker](/youtube-live-clips) page covers the YouTube workflow in more detail.',
        ],
        figure: FIGURES.paste,
      },
      {
        heading: 'Choosing moments and editing the result',
        paragraphs: [
          'Clip Network suggests moments from the transcript of each recording, with timestamps you can keep, trim or replace, and you can set a start and end yourself. OpusClip offers the same kind of suggestion, and on Pro you can also prompt for a particular event, which helps when you know exactly what you want from a long video.',
          'For finishing, OpusClip’s paid plans include a timeline editor and features such as motion graphics and B-roll. If you want to restyle clips heavily inside one tool, that is where OpusClip is the better fit. Clip Network focuses on getting a captioned clip ready to review: corrected captions, a consistent framing per creator, sound effects and four aspect ratios. When a clip needs more, it exports an XML timeline and captions to finish in Premiere Pro or DaVinci Resolve; OpusClip offers editor export on Pro.',
          'A fair practical test: put the same gameplay segment through both tools and compare the framing, how long caption corrections take, and how cleanly the clip hands off to your editor.',
        ],
      },
      {
        heading: 'Team review and publishing',
        paragraphs: [
          'Clip Network is designed for a shared handoff. An editor prepares clips, every clip is checked against the creator’s or campaign’s rules (required topics, banned words, clickbait, logos), and a reviewer approves, rejects or sends it back. Approval is manual by default. With Autopilot on, clips that pass every check can be approved for you, while flagged clips still wait for a person. The [clip approval workflow](/guides/clip-approval-workflow) guide shows one flagged clip through that process.',
          'OpusClip’s Pro plan includes a team workspace (two seats, up to four with add-on packs) and a social scheduler. Its pricing page does not describe rule checks or an approval step before posting.',
          'For an agency with several creators and client accounts, that review step is usually the deciding factor; see [clipping agency software](/clipping-agency-software). For publishing once clips are approved, see [auto post clips](/auto-post-clips).',
        ],
      },
      {
        heading: 'Which plan fits your workload?',
        paragraphs: ['Work it out from one representative month:'],
        ordered: [
          'Add up the hours of recordings you clip, and note the longest single recording.',
          'Count the finished clips you actually post, not the ones you generate and discard.',
          'List the social accounts and the people who edit or approve.',
          `Check each tool’s limits against those numbers. On Clip Network, recording length sets the floor: Free clips ${FREE.maxRunHours} hour of a recording at a time, Starter whole recordings up to ${STARTER.maxRecordingHours} hours, Pro up to ${PRO.maxRecordingHours}. On OpusClip, credits and seats usually decide the plan.`,
        ],
        after: [
          `If your month is a handful of short videos with heavy editing, OpusClip Starter is the cheaper entry point. If it is dozens of hours of streams with clips to review and publish, compare Clip Network Starter or Pro on our [pricing](/pricing) page, or test with the [free clipping tool](/free-clipping-tool) first.`,
        ],
      },
      {
        heading: 'Our recommendation',
        paragraphs: [
          'Pick Clip Network for recurring stream clipping where rules and approval matter, especially across several creators. Pick OpusClip for editing-led repurposing of varied video, or if prompt-based clipping and an in-app timeline editor are what you need. If you are also weighing Vizard, see the [Vizard alternative](/vizard-alternative) page. For the wider picture of the workflow, read the [stream clipping guide](/guides/what-is-stream-clipping), or compare the general [AI clipping tool](/ai-clipping-tool) and [free AI clipping tool](/free-clipping-tool) pages.',
        ],
        cta: 'Try Clip Network free',
      },
    ],
    faqs: [
      { q: 'Does OpusClip support Twitch?', a: 'Yes. OpusClip lists Twitch link import on its Pro and Business plans. You paste each video link; its automatic import works from a verified YouTube account.' },
      { q: 'Which free plan exports without a watermark?', a: `Clip Network Free includes ${FREE.monthlyClipLimit} clips a month, ${FREE.hdClips} of them with no Clip Network watermark. OpusClip’s Free plan exports are watermarked and available for three days.` },
      { q: 'Which tool can follow recurring stream recordings?', a: 'On Starter and up, Clip Network follows Twitch, YouTube and Kick channels and clips each new recording once it is available. OpusClip imports automatically from a verified YouTube account on Starter and above.' },
      { q: 'Does either tool clip a stream while it is live?', a: 'Clip Network starts once a recording is available on the channel. OpusClip works from video links and uploads.' },
      { q: 'Can I review clips before they are published?', a: 'In Clip Network, yes: clips wait for approval by default, and flagged clips always wait for a person even with Autopilot on.' },
      { q: 'Which free plan is best for streams?', a: `It depends on your footage. For Twitch, YouTube or Kick streams, Clip Network’s Free plan includes ${FREE.monthlyClipLimit} clips a month you can export, ${FREE.hdClips} of them with no watermark. Klap and Submagic offer free trials, but exporting needs a paid plan.` },
      { q: 'Can I finish clips in Premiere Pro or DaVinci Resolve?', a: 'Both offer it. OpusClip lists editor export on Pro. Clip Network exports an XML timeline with captions from the clip page.' },
    ],
    related: ['/opus-clip-alternative', '/klap-alternative', '/submagic-alternative', '/free-clipping-tool'],
    updated: SEARCH_DATA_REFRESH_2,
    competitors: [OPUS, KLAP, SUBMAGIC],
  },
  {
    path: '/vizard-alternative',
    title: 'Vizard alternative for clipping live streams',
    description: 'Looking for a Vizard alternative? Clip Network turns Twitch, YouTube and Kick streams into captioned clips automatically, checks brand rules and posts approved clips to TikTok, Shorts and Reels.',
    label: 'Compare',
    h1: 'A Vizard alternative for streams',
    answer: `If you are looking for a Vizard alternative for stream content, Clip Network clips Twitch, YouTube and Kick recordings automatically as they appear on the channel, picks moments with AI, adds word-by-word captions and sound effects, checks every clip against your brand rules and posts the clips you approve to ${POSTS_TO}. Free includes ${FREE.monthlyClipLimit} clips a month, ${FREE.hdClips} of them with no watermark.`,
    steps: [SHARED_STEPS.add, SHARED_STEPS.pick, SHARED_STEPS.make, SHARED_STEPS.approve],
    blocks: [
      {
        heading: 'Made for streams and teams',
        paragraphs: ['Clip Network suits you if you:'],
        bullets: [
          'Clip streamers on Twitch, Kick or YouTube Live as they go live, week after week',
          'Need every clip checked against a creator’s or campaign’s rules before it posts',
          'Work as a team, with editors and reviewers in one approval queue',
          'Post to TikTok, Shorts, Reels, Facebook Reels and X from one place',
        ],
      },
      {
        heading: 'Compare on your own content',
        paragraphs: [
          `Run the same recording through both and judge the moments, captions and time to posting. Clip Network’s Free plan includes ${FREE.monthlyClipLimit} clips a month, ${FREE.hdClips} of them with no watermark. Vizard is a trademark of its owner; Clip Network is not affiliated with it.`,
        ],
      },
    ],
    faqs: [
      { q: 'What is a Vizard alternative for Twitch and Kick?', a: 'Clip Network watches Twitch, YouTube and Kick channels, clips each new recording automatically and posts approved clips to short-video platforms.' },
      { q: 'Is there a free alternative with no watermark?', a: `Partly. Clip Network’s Free plan includes ${FREE.monthlyClipLimit} clips a month, and ${FREE.hdClips} of them can be saved in full HD with no watermark. Paid plans add none.` },
    ],
    related: ['/opus-clip-alternative', '/auto-clipper', '/free-clipping-tool', '/clipping-agency-software'],
    updated: UPDATED,
  },
  {
    path: '/live-clipping',
    title: 'AI live clipping: clips while the stream is still live',
    description: 'Clip Network is testing AI live clipping: clips from a YouTube broadcast while it is still live. Today it clips each stream once the recording is ready.',
    label: 'Live clipping',
    h1: 'AI live clipping, in testing',
    answer: `Live clipping means making short clips from a stream while it is still being broadcast, instead of waiting for the recording. Clip Network is testing it for YouTube live broadcasts and it is not yet switched on for workspaces. Today Clip Network clips every Twitch, YouTube and Kick stream as soon as its recording is available: AI picks the moments, captions them, checks your brand rules and posts the clips you approve to ${POSTS_TO}.`,
    steps: [
      { name: 'Add the channel', text: 'Add the creator’s Twitch, YouTube or Kick channel with its framing, caption style and brand rules.' },
      { name: 'Turn on auto-clip', text: 'Switch on “Auto-clip my next stream”, and each new recording is clipped as soon as it is available, without anyone starting it.' },
      SHARED_STEPS.make,
      SHARED_STEPS.approve,
    ],
    blocks: [
      {
        heading: 'What works today, and what is in testing',
        paragraphs: ['To be exact about it:'],
        bullets: [
          'Available now: clips from every finished Twitch, YouTube and Kick stream, made automatically once the recording is ready, with captions, sound effects, brand checks and posting',
          'In testing: clips from YouTube broadcasts while they are still live, made from the stream in short stretches so the first clips arrive during the broadcast',
        ],
        after: ['Until live clipping is switched on, a live broadcast shows as waiting for its replay, and it is clipped as soon as the replay is ready.'],
      },
      {
        heading: 'Why clip a stream while it is live',
        paragraphs: [
          'Short-video audiences move fast: a moment posted the same evening can reach people while the stream is still being talked about. Live clipping trades a little choice (it sees only the stream so far, not the whole thing) for speed. Clipping after the stream sees everything, so it can pick the strongest moments of the whole broadcast.',
          'Either way, clips are checked against your brand rules before they post, and flagged clips always wait for a person. The [auto clipper](/auto-clipper) page covers how finished streams are clipped today, and the [stream clipping guide](/guides/what-is-stream-clipping) explains each step.',
        ],
      },
      {
        heading: 'Who it is for',
        paragraphs: [
          'Live clipping matters most for long broadcasts: events, launches, sports and news streams, and creators who stream for many hours. If you run [clipping campaigns](/clipping-campaigns), clips that post during the stream can count towards a campaign sooner.',
        ],
        cta: 'Start free',
      },
    ],
    faqs: [
      { q: 'What is AI live clipping?', a: 'Making short clips from a stream while it is still being broadcast, with AI choosing the moments, instead of waiting for the recording to finish.' },
      { q: 'Can Clip Network clip a stream while it is live?', a: 'Not yet for workspaces. It is being tested for YouTube live broadcasts. Today Clip Network clips each Twitch, YouTube and Kick stream as soon as its recording is available.' },
      { q: 'What is the difference between live clipping and clipping the recording?', a: 'Live clipping makes clips during the broadcast from the stream so far, so they post sooner. Clipping the recording waits until the stream ends and chooses from the whole broadcast, so it can pick the strongest moments.' },
      { q: 'Will live clipping work for Twitch and Kick?', a: 'Testing covers YouTube broadcasts first. Twitch and Kick streams are clipped once their recordings are available.' },
      { q: 'When will live clipping be available?', a: 'There is no date yet. This page is updated when it is switched on. Until then, a free account clips each stream as soon as its recording is ready.' },
    ],
    related: ['/auto-clipper', '/youtube-live-clips', '/ai-clipping-tool', '/guides/what-is-stream-clipping'],
    updated: RATES_CHECKED,
  },
  {
    path: '/opus-clip-alternative',
    comparison: true,
    title: 'Opus Clip alternatives for Twitch and Kick streams',
    description: `Opus Clip alternatives for streams compared: Clip Network, Klap, StreamLadder and EasyClippers on Twitch and Kick, free plans, watermarks and price per stream hour, checked ${ROUNDUP_CHECKED_LABEL}.`,
    disclosure: `Clip Network publishes this page and is one of the tools listed. It is based on each product’s public pricing and help pages, checked ${ROUNDUP_CHECKED_LABEL}. We have not run a side-by-side test of output quality or speed, so the page makes no claims about either. OpusClip, Klap, StreamLadder and EasyClippers are trademarks of their owners; Clip Network is not affiliated with them.`,
    label: 'Alternatives',
    h1: 'An Opus Clip alternative built for streams',
    answer: `If you clip the same Twitch, Kick or YouTube channels every week, Clip Network follows them for you, finds the moments, checks every clip against your rules and posts the ones you approve. Its Free plan includes ${FREE.monthlyClipLimit} clips and ${FREE.monthlyAnalysisHours} hours of stream a month from links you paste, with ${FREE.hdClips} clips in full HD and no watermark. Paid plans follow channels and are priced by hours of stream rather than credits per minute. OpusClip remains the stronger choice for prompting one exact moment or editing in a timeline.`,
    steps: TRY_BOTH_STEPS,
    blocks: [
      {
        heading: 'Why people look for an Opus Clip alternative',
        paragraphs: [
          'OpusClip is built around one video at a time: you bring a link or a file, and it suggests clips you can edit in depth. Streams are different. A streamer who goes live four times a week produces four long recordings, and OpusClip’s automatic import works only from your own YouTube channel, with Twitch links on its Pro plan.',
          `Long recordings also cost more in credits. OpusClip counts about one credit per minute of video, so a 3-hour stream uses about 180 credits, more than its Starter month. On Clip Network the same stream uses 3 of Starter’s ${STARTER.monthlyAnalysisHours} hours.`,
        ],
      },
      {
        heading: 'Opus Clip alternatives for streams at a glance',
        paragraphs: [`US dollar prices on monthly billing, checked ${ROUNDUP_CHECKED_LABEL} against each product’s own pages.`],
        table: {
          caption: 'OpusClip and four alternatives compared for stream clipping',
          columns: ['Tool', 'Follows channels', 'Twitch and Kick', 'Free plan', 'Entry paid plan', 'Rule checks and approval'],
          rows: [
            ['Clip Network', 'Twitch, Kick and YouTube channels', 'Follow or paste a link, any plan', `${FREE.monthlyClipLimit} clips and ${FREE.monthlyAnalysisHours} hours a month, ${FREE.hdClips} clips with no watermark`, `$${STARTER.priceMonthlyUsd}: ${STARTER.monthlyAnalysisHours} hours, ${STARTER.monthlyClipLimit} clips`, 'Every clip scored against your rules; approval by default; client sign-off'],
            ['OpusClip', 'Your own YouTube channel, Starter and up', 'Twitch links on Pro; Kick links accepted', '60 credits a month, watermark, exports kept 3 days', '$15: 150 credits (about 2.5 hours)', 'Not described on its pricing page'],
            ['Klap', 'Not described', 'Through its API only', 'One-video trial; download needs a paid plan', '$29: 100 clips', 'Virality score; no approval step described'],
            ['StreamLadder', 'Not described; you pick each stream', 'Paste a VOD link', 'Editor with basic edits free', '$15', 'Not described'],
            ['EasyClippers', 'Yes', 'Yes, including live clipping', '30 minutes a week, small mark on clips', '$9.99: 10 hours', 'Not described'],
          ],
          note: `Checked ${ROUNDUP_CHECKED_LABEL}. Prices are in US dollars on monthly billing; taxes may be added at checkout, and several tools list cheaper yearly billing. "Not described" means the pages we read did not describe it, not that the tool lacks it. Plans change, so check each pricing page before you buy.`,
          sources: [
            { href: '/pricing', label: 'Clip Network pricing' },
            { href: 'https://www.opus.pro/pricing', label: 'OpusClip pricing' },
            { href: 'https://help.opus.pro/docs/article/auto-import', label: 'OpusClip auto-import' },
            { href: 'https://klap.app/pricing', label: 'Klap pricing' },
            { href: 'https://streamladder.com/pricing', label: 'StreamLadder pricing' },
            { href: 'https://easyclippers.com/pricing', label: 'EasyClippers pricing' },
          ],
        },
        cta: 'Try one recording free',
      },
      {
        heading: 'Why streamers and clippers switch to Clip Network',
        paragraphs: [
          'You clip streams, not single videos. On a paid plan, add a Twitch, Kick or YouTube channel once, and every new recording is picked up, with no pasting links after every stream. See the [auto clipper](/auto-clipper).',
          'Nothing posts that breaks the rules. Each clip is scored against your required topics, banned words, clickbait and logo rules, and flagged clips always wait for a person. For [clipping campaigns](/clipping-campaigns) that pay only for clips that follow the brief, that is the difference between paid and rejected.',
          'Your client can say yes. Invite a client to approve or send back the clips of their campaign, without seeing the rest of your workspace. See [clipping agency software](/clipping-agency-software).',
          `Free clips are yours to keep, with no three-day export window, and ${FREE.hdClips} a month have no watermark.`,
        ],
      },
      {
        heading: 'When OpusClip is the better choice',
        paragraphs: [
          'Choose OpusClip if you want to prompt for one exact moment, edit in a timeline with B-roll and motion graphics, import from sources such as Zoom, Vimeo or Riverside, or try live clipping, which OpusClip lists as a private beta. Clip Network clips each stream once its recording is available. For the full head-to-head, see [Clip Network vs OpusClip](/vs-opusclip).',
        ],
      },
    ],
    faqs: [
      { q: 'What is the best free Opus Clip alternative for streams?', a: `For Twitch, Kick or YouTube streams, Clip Network’s Free plan gives ${FREE.monthlyClipLimit} clips and ${FREE.monthlyAnalysisHours} hours of stream a month, with ${FREE.hdClips} clips free of a watermark and no card. OpusClip’s Free plan gives 60 credits a month, with a watermark, and clips can be exported for three days.` },
      { q: 'Does Clip Network work with Twitch and Kick?', a: 'Yes. On every plan you can paste a past broadcast link. On Starter and up, follow a Twitch, Kick or YouTube channel and each new recording is clipped.' },
      { q: 'How is pricing different from OpusClip credits?', a: `OpusClip counts about one credit per minute of video, so a 3-hour stream uses about 180 credits. Clip Network counts hours of stream: the same stream uses 3 of Starter’s ${STARTER.monthlyAnalysisHours} hours a month.` },
      { q: 'Can Clip Network clip a stream while it is live?', a: 'Not yet. It clips each stream as soon as its recording is available.' },
      { q: 'Can my client approve clips before they post?', a: 'Yes. Invite a client to a campaign, and they can approve, reject or send back its clips without seeing the rest of your workspace. Nothing posts without approval unless you turn on Autopilot.' },
      { q: 'When is OpusClip the better choice?', a: 'When you want to prompt for one exact moment, edit in a timeline with B-roll, or import from sources such as Zoom or Riverside. OpusClip is built around editing single videos; Clip Network around clipping the same channels every week.' },
    ],
    related: ['/vs-opusclip', '/klap-alternative', '/vizard-alternative', '/free-clipping-tool'],
    updated: SEARCH_DATA_REFRESH_2,
    competitors: [OPUS, KLAP, { name: 'StreamLadder', url: 'https://streamladder.com/' }, { name: 'EasyClippers', url: 'https://easyclippers.com/' }],
  },
  {
    path: '/eklipse-alternative',
    comparison: true,
    title: 'Eklipse alternative with a free plan for Twitch and Kick',
    description: `Eklipse ended its free clipping plan in June 2026. Compare Clip Network and Eklipse on free use, Twitch and Kick channels, approvals, teams and posting, checked ${ROUNDUP_CHECKED_LABEL}.`,
    disclosure: `Clip Network publishes this page and makes one of the two tools compared. It is based on each product’s public pricing, help and feature pages, checked ${ROUNDUP_CHECKED_LABEL}. We have not run a side-by-side test of output quality or speed, so the page makes no claims about either. Eklipse is a trademark of its owner; Clip Network is not affiliated with it.`,
    label: 'Comparison',
    h1: 'An Eklipse alternative that is still free',
    answer: `Eklipse and Clip Network both follow Twitch, Kick and YouTube channels and clip each new stream. Eklipse ended its free clipping plan in June 2026, so clipping there now starts at $24.99 a month. Clip Network’s Free plan still includes ${FREE.monthlyClipLimit} clips and ${FREE.monthlyAnalysisHours} hours of stream a month, ${FREE.hdClips} clips with no watermark, from links you paste; following a channel starts with Starter. It adds rule checks, client approval and team roles. Choose Eklipse if you want live clipping of Call of Duty on Twitch.`,
    steps: TRY_BOTH_STEPS,
    blocks: [
      {
        heading: 'Quick verdict',
        paragraphs: [
          'Eklipse is the closest tool to Clip Network: connect a channel, and recordings are scanned after each stream. Its Content Agent prepares three clips after a stream and queues them for approval. The differences are the free plan, checks against a brief, and working with a team or a client.',
          'For a streamer who wants a few clips after every stream and plays Call of Duty on Twitch, Eklipse’s live clipping is a real advantage. For clippers and agencies working to someone else’s rules, Clip Network fits better.',
        ],
      },
      {
        heading: 'Pricing and features at a glance',
        paragraphs: [`US dollar prices on monthly billing, checked ${ROUNDUP_CHECKED_LABEL}. Eklipse also sells 6-month and yearly plans.`],
        table: {
          caption: 'Clip Network and Eklipse plans and workflow compared',
          columns: ['What to compare', 'Clip Network', 'Eklipse'],
          rows: [
            ['Channels', 'Follow Twitch, Kick and YouTube channels, or paste a single past broadcast link.', 'Connect Twitch, Kick, Facebook or your own YouTube channel; recordings are scanned after each stream.'],
            ['Free use', `Free plan: ${FREE.monthlyClipLimit} clips and ${FREE.monthlyAnalysisHours} hours of stream a month, ${FREE.hdClips} clips with no watermark.`, 'Free clipping plan ended in June 2026. Free sign-up shows a preview of a couple of clips.'],
            ['Entry paid plan', `Starter, $${STARTER.priceMonthlyUsd}/month: ${STARTER.monthlyAnalysisHours} hours, ${STARTER.monthlyClipLimit} clips, ${STARTER.maxCreators} creators.`, 'Premium, $24.99/month. Premium Pro, $39.99/month.'],
            ['Live clipping', 'Not yet: each stream is clipped once its recording is available.', 'Premium Pro only, on Twitch, for four Call of Duty titles.'],
            ['Checks and approval', 'Every clip scored against the creator’s rules (required topics, banned words, clickbait, logos). Approval by default; flagged clips always wait for a person.', 'Content Agent queues clips and never posts without approval. Rule checks are not described.'],
            ['Teams and clients', 'Owner, admin, member and viewer roles, and a client role that approves only its campaign’s clips.', 'Not described on the pages we read.'],
            ['Posting', CN_POSTING, 'TikTok, Shorts, Reels and Facebook; X from live clipping.'],
          ],
          note: `Checked ${ROUNDUP_CHECKED_LABEL}. Prices are in US dollars; taxes may be added at checkout. Eklipse’s monthly hour or clip limits were not listed on the pages we read. Plans change, so check both pricing pages before you buy.`,
          sources: [
            { href: '/pricing', label: 'Clip Network pricing' },
            { href: 'https://eklipse.gg/help/how-much-does-eklipse-premium-cost/', label: 'Eklipse Premium cost' },
            { href: 'https://blog.eklipse.gg/eklipse-news-and-guide/is-eklipse-free-pricing-and-features-explained.html', label: 'Eklipse: is Eklipse free?' },
            { href: 'https://eklipse.gg/features/content-agent/', label: 'Eklipse Content Agent' },
            { href: 'https://eklipse.gg/features/live-clipping/', label: 'Eklipse live clipping' },
          ],
        },
        cta: 'Try one recording free',
      },
      {
        heading: 'Clipping for someone else',
        paragraphs: [
          'A [clipping campaign](/clipping-campaigns) or a client pays only for clips that follow the brief. Clip Network checks each clip against those rules before it can post and keeps a record of who approved what. A client can be invited to approve or send back their campaign’s clips without seeing the rest of the workspace; see [clipping agency software](/clipping-agency-software).',
        ],
      },
    ],
    faqs: [
      { q: 'Is Eklipse still free?', a: 'Eklipse ended its free clipping plan in June 2026. A free account shows a preview of a couple of clips; clipping needs Premium, from $24.99 a month.' },
      { q: 'What is a free Eklipse alternative for Twitch and Kick?', a: `Clip Network’s Free plan clips Twitch, Kick and YouTube links you paste and includes ${FREE.monthlyClipLimit} clips and ${FREE.monthlyAnalysisHours} hours of stream a month, with ${FREE.hdClips} clips free of a watermark and no card.` },
      { q: 'Does Clip Network clip live like Eklipse?', a: 'Not yet. Clip Network clips each stream once its recording is available. Eklipse’s live clipping covers four Call of Duty titles on Twitch, on Premium Pro.' },
    ],
    related: ['/opus-clip-alternative', '/auto-clipper', '/free-clipping-tool', '/twitch-clip-maker'],
    updated: ROUNDUP_CHECKED,
    competitors: [{ name: 'Eklipse', url: 'https://eklipse.gg/' }],
  },
  {
    path: '/reap-alternative',
    comparison: true,
    title: 'Reap alternative for Twitch and Kick streams',
    description: `Compare Clip Network and Reap on stream hours, free plan watermarks, Twitch and Kick, channel following, approvals and posting, checked ${ROUNDUP_CHECKED_LABEL}.`,
    disclosure: `Clip Network publishes this page and makes one of the two tools compared. It is based on each product’s public pricing and feature pages, checked ${ROUNDUP_CHECKED_LABEL}. We have not run a side-by-side test of output quality or speed, so the page makes no claims about either. Reap is a trademark of its owner; Clip Network is not affiliated with it.`,
    label: 'Comparison',
    h1: 'A Reap alternative for streams',
    answer: `Choose Clip Network if you clip the same Twitch, Kick or YouTube channels every week and want each new recording picked up, checked against your rules and approved before it posts, with ${STARTER.monthlyAnalysisHours} stream hours on Starter at $${STARTER.priceMonthlyUsd}. Choose Reap if you want its API and MCP tools, LinkedIn posting, or a lower entry price for about 10 hours a month. Clip Network’s Free plan has ${FREE.hdClips} clips a month with no watermark; Reap’s free plan adds a watermark.`,
    steps: TRY_BOTH_STEPS,
    blocks: [
      {
        heading: 'Pricing and features at a glance',
        paragraphs: [`US dollar prices on monthly billing, checked ${ROUNDUP_CHECKED_LABEL}. Reap also lists lower prices billed yearly.`],
        table: {
          caption: 'Clip Network and Reap plans and workflow compared',
          columns: ['What to compare', 'Clip Network', 'Reap'],
          rows: [
            ['Free plan', `${FREE.monthlyClipLimit} clips and ${FREE.monthlyAnalysisHours} hours of stream a month, ${FREE.hdClips} clips with no watermark.`, '1 hour a month, 720p, watermark, one social account, one post a day.'],
            ['Entry paid plan', `Starter, $${STARTER.priceMonthlyUsd}/month: ${STARTER.monthlyAnalysisHours} hours, ${STARTER.monthlyClipLimit} clips.`, 'Creator, $16.99/month: 10 hours.'],
            ['Next plan up', `Pro, $${PRO.priceMonthlyUsd}/month: ${PRO.monthlyAnalysisHours} hours, ${PRO.monthlyClipLimit} clips, ${PRO.maxCreators} creators.`, 'Studio, $45/month: 20 hours, you and 3 teammates.'],
            ['Twitch and Kick', 'Follow the channel or paste a past broadcast link, any plan.', 'Twitch links on every plan. Kick: its pricing lists Kick links, while its gamers page says to upload Kick VODs as files.'],
            ['New streams', 'Each new recording on a followed channel is picked up once it is available.', 'Following a channel is not described in its docs.'],
            ['Checks and approval', 'Every clip scored against the creator’s rules; approval by default; client sign-off.', 'Client approval is not described.'],
            ['Posting', CN_POSTING, 'TikTok, Reels, Shorts, Facebook and LinkedIn on Creator; X on Studio.'],
          ],
          note: `Checked ${ROUNDUP_CHECKED_LABEL}. Prices are in US dollars; taxes may be added at checkout. Plans change, so check both pricing pages before you buy.`,
          sources: [
            { href: '/pricing', label: 'Clip Network pricing' },
            { href: 'https://reap.video/pricing', label: 'Reap pricing' },
            { href: 'https://reap.video/use-cases/gamers', label: 'Reap for gamers' },
          ],
        },
        cta: 'Try one recording free',
      },
      {
        heading: 'Hours for long streams',
        paragraphs: [
          `Streams are long. Four 3-hour streams a week is about 48 hours a month: more than Reap’s Studio plan includes, and within Clip Network’s Pro plan (${PRO.monthlyAnalysisHours} hours). For one or two short videos a week, Reap’s Creator plan costs less.`,
        ],
      },
    ],
    faqs: [
      { q: 'What is a good Reap alternative for Twitch streams?', a: 'Clip Network follows Twitch, Kick and YouTube channels and clips each new recording automatically, so you do not paste or upload each stream.' },
      { q: 'Is there a Reap alternative without a watermark on the free plan?', a: `For some clips, yes. Clip Network’s Free plan includes ${FREE.monthlyClipLimit} clips a month, ${FREE.hdClips} of them in full HD with no watermark. Reap’s free plan adds a watermark.` },
    ],
    related: ['/opus-clip-alternative', '/kick-vod-clipper', '/twitch-clip-maker', '/free-clipping-tool'],
    updated: ROUNDUP_CHECKED,
    competitors: [{ name: 'Reap', url: 'https://reap.video/' }],
  },
  {
    path: '/klap-alternative',
    comparison: true,
    title: 'Klap alternative for Twitch and Kick streams',
    description: `Compare Clip Network and Klap: channel following for Twitch, YouTube and Kick, free plans, prices, approvals and posting, checked ${ALTERNATIVES_CHECKED_LABEL}.`,
    disclosure: `Clip Network publishes this page and makes one of the two tools compared. It is based on each product’s public pricing and feature pages, checked ${ALTERNATIVES_CHECKED_LABEL}. We have not run a side-by-side test of output quality or speed, so the page makes no claims about either. Klap is a trademark of its owner; Clip Network is not affiliated with it.`,
    label: 'Comparison',
    h1: 'A Klap alternative for streams',
    answer: `Choose Clip Network if you clip Twitch, YouTube or Kick streams every week and want each new recording picked up from the channel, checked against your rules and approved before it posts. Choose Klap if you turn individual YouTube videos or uploads into shorts and want posting to LinkedIn or editing in many languages. Both start at $${STARTER.priceMonthlyUsd} a month for ${STARTER.monthlyClipLimit} clips; Clip Network also has a free plan with ${FREE.monthlyClipLimit} clips a month.`,
    steps: TRY_BOTH_STEPS,
    blocks: [
      {
        heading: 'Quick verdict',
        paragraphs: [
          'Klap is built around a video you bring to it: paste a YouTube link or upload a file, and it suggests clips with a virality score, reframes them and adds captions, in 99+ languages. Clip Network is built around channels you follow: add a Twitch, YouTube or Kick channel once and every new recording is listed, clipped and checked against the creator’s rules.',
          'For a podcaster or YouTuber repurposing one video at a time, Klap fits. For a clipper or agency working through the same streamers every week, Clip Network fits the routine.',
        ],
      },
      {
        heading: 'Pricing and features at a glance',
        paragraphs: [`US dollar prices on monthly billing, checked ${ALTERNATIVES_CHECKED_LABEL}. Klap also sells yearly plans at half the monthly price.`],
        table: {
          caption: 'Clip Network and Klap plans and workflow compared',
          columns: ['What to compare', 'Clip Network', 'Klap'],
          rows: [
            ['Sources', 'Follow Twitch, YouTube and Kick channels, or paste a single past broadcast or video link.', 'Paste a YouTube link or upload a file. Source videos up to 3 hours.'],
            ['New streams', 'Each new recording on a followed channel is picked up once it is available; with auto-clip on, it is clipped automatically.', 'Its pages do not describe following a channel.'],
            ['Free use', `Free plan: ${FREE.monthlyClipLimit} clips and ${FREE.monthlyAnalysisHours} hours of footage a month, ${FREE.hdClips} clips with no watermark, download or post.`, 'Free trial on one video, no card. Downloading or posting needs a paid plan.'],
            ['Entry paid plan', `Starter, $${STARTER.priceMonthlyUsd}/month: ${STARTER.monthlyClipLimit} clips and ${STARTER.monthlyAnalysisHours} analysis hours.`, 'Basic, $29/month: 100 clips. No watermark on paid exports.'],
            ['Next plan up', `Pro, $${PRO.priceMonthlyUsd}/month: ${PRO.monthlyClipLimit} clips, ${PRO.maxCreators} creators.`, 'Pro, $59/month: 300 clips. Pro+, $189/month: 1,000 clips, for teams.'],
            ['Checks and approval', 'Every clip is scored against the creator’s rules (required topics, banned words, clickbait, logos). Manual approval by default; flagged clips always wait for a person.', 'A virality score per clip. Its pages do not describe rule checks or an approval step.'],
            ['Posting', CN_POSTING, 'Posts and schedules to TikTok, YouTube, Instagram, LinkedIn and Facebook. Unlimited social accounts.'],
            ['Editing', 'Word-by-word captions you can correct, editing styles, sound effects, four aspect ratios, and an XML timeline for Premiere Pro or DaVinci Resolve.', 'Reframing with layouts (split screen, gaming), animated captions, an editor with B-roll and hook titles, 99+ languages.'],
          ],
          note: `Checked ${ALTERNATIVES_CHECKED_LABEL}. Prices are in US dollars on monthly billing; taxes may be added at checkout. Klap’s API is priced separately. Plans change, so check both pricing pages before you buy.`,
          sources: [
            { href: '/pricing', label: 'Clip Network pricing' },
            { href: '/docs', label: 'Clip Network help guide' },
            { href: 'https://klap.app/pricing', label: 'Klap pricing' },
            { href: 'https://klap.app', label: 'Klap features' },
          ],
        },
        cta: 'Try one recording free',
      },
      {
        heading: 'Streams versus single videos',
        paragraphs: [
          'Klap’s pages describe YouTube links and uploads. If your footage is on Twitch or Kick, you would download each broadcast and upload it. Clip Network follows the channel instead, so a streamer who goes live four times a week produces four recordings to clip without anyone fetching them. The [auto clipper](/auto-clipper) page explains how that works.',
          'If your footage is one YouTube video at a time, both tools take the link, and the choice comes down to editing, languages and where you post.',
        ],
      },
      {
        heading: 'Clipping for someone else',
        paragraphs: [
          'Clipping a client’s streams or a [clipping campaign](/clipping-campaigns) comes with rules, and a clip that breaks one is not paid or gets taken down. Clip Network checks every clip against those rules before it can post and keeps a record of who approved what. Klap scores clips for virality, which helps choose the strongest moments but does not check a brief.',
          'For a team, Clip Network has one approval queue with owner, admin, member and viewer roles; see [clipping agency software](/clipping-agency-software).',
        ],
      },
    ],
    faqs: [
      { q: 'What is a good Klap alternative for Twitch streams?', a: 'Clip Network follows Twitch, YouTube and Kick channels and clips each new recording automatically, so you do not download and upload each stream.' },
      { q: 'Is there a free Klap alternative?', a: `Clip Network’s Free plan includes ${FREE.monthlyClipLimit} clips a month, ${FREE.hdClips} of them with no watermark, and you can download or post them. Klap offers a free trial on one video.` },
      { q: 'Which costs less, Klap or Clip Network?', a: `Both entry plans are $29 a month for 100 clips on monthly billing. Klap’s yearly billing halves its price; Clip Network has a free plan with ${FREE.monthlyClipLimit} clips a month.` },
      { q: 'Does Klap post to X?', a: 'Klap’s pages list TikTok, YouTube, Instagram, LinkedIn and Facebook. Clip Network posts to X, YouTube Shorts, Instagram Reels and Facebook Reels, and sends TikTok posts to the account’s inbox.' },
    ],
    related: ['/opus-clip-alternative', '/submagic-alternative', '/auto-clipper', '/free-clipping-tool'],
    updated: ALTERNATIVES_CHECKED,
    competitors: [KLAP],
  },
  {
    path: '/submagic-alternative',
    comparison: true,
    title: 'Submagic alternative for clipping long streams',
    description: `Compare Clip Network and Submagic: clipping Twitch, YouTube and Kick streams versus captioning short videos, free use, prices and posting, checked ${ALTERNATIVES_CHECKED_LABEL}.`,
    disclosure: `Clip Network publishes this page and makes one of the two tools compared. It is based on each product’s public pricing and feature pages, checked ${ALTERNATIVES_CHECKED_LABEL}. We have not run a side-by-side test of output quality or speed, so the page makes no claims about either. Submagic is a trademark of its owner; Clip Network is not affiliated with it.`,
    label: 'Comparison',
    h1: 'A Submagic alternative for streams',
    answer: `Choose Submagic if your main job is captioning and polishing short videos, with B-roll, transitions and captions in many languages. Choose Clip Network if your main job is turning long Twitch, YouTube or Kick streams into clips every week: it follows the channel, clips each new recording, checks your rules and posts the clips you approve. Clip Network’s Free plan includes ${FREE.monthlyClipLimit} clips a month from links you paste, ${FREE.hdClips} of them with no watermark; following a channel starts with Starter.`,
    steps: TRY_BOTH_STEPS,
    blocks: [
      {
        heading: 'Quick verdict',
        paragraphs: [
          'Submagic started as a captioning tool and still meters most plans in captioned short videos, with a smaller allowance of long videos clipped through its Magic Clips feature. Clip Network does the opposite: its plans are built around hours of long recordings and the clips made from them.',
          'If you edit shorts you already have, Submagic’s editing is the stronger fit. If you start from streams of several hours, Clip Network is built for that volume.',
        ],
      },
      {
        heading: 'Pricing and features at a glance',
        paragraphs: [`US dollar prices, checked ${ALTERNATIVES_CHECKED_LABEL}. Submagic also lists lower prices billed yearly.`],
        table: {
          caption: 'Clip Network and Submagic plans and workflow compared',
          columns: ['What to compare', 'Clip Network', 'Submagic'],
          rows: [
            ['Main job', 'Clipping long streams and videos into captioned shorts.', 'Captioning and editing short videos; Magic Clips turns long videos into shorts.'],
            ['Sources', 'Follow Twitch, YouTube and Kick channels, or paste a single past broadcast or video link.', 'Upload MP4 or MOV, import from Google Drive, or paste a YouTube link (Magic Clips only).'],
            ['New streams', 'Each new recording on a followed channel is picked up once it is available.', 'Its pages do not describe following a channel, or Twitch and Kick.'],
            ['Free use', `Free plan: ${FREE.monthlyClipLimit} clips and ${FREE.monthlyAnalysisHours} hours of footage a month, ${FREE.hdClips} clips with no watermark, download or post.`, 'A free account gets credits for one Magic Clips run a month; exporting needs a paid plan.'],
            ['Entry paid plan', `Starter, $${STARTER.priceMonthlyUsd}/month: ${STARTER.monthlyClipLimit} clips and ${STARTER.monthlyAnalysisHours} analysis hours.`, 'Starter, $19/month ($12 billed yearly): 15 captioned videos and 5 long videos clipped a month.'],
            ['Next plan up', `Pro, $${PRO.priceMonthlyUsd}/month: ${PRO.monthlyClipLimit} clips, ${PRO.maxCreators} creators.`, 'Pro, $39/month: 40 captioned videos, 15 long videos clipped. Business, $69/month: 100 and 37.'],
            ['Checks and approval', 'Every clip is scored against the creator’s rules. Manual approval by default; flagged clips always wait for a person.', 'A shared team workspace to upload, edit and review. Its pages do not describe rule checks or an approval step.'],
            ['Posting', CN_POSTING, 'Posts to TikTok, Instagram and YouTube Shorts; LinkedIn, Facebook and X listed as coming soon. Scheduling on Pro and Business.'],
            ['Editing', 'Word-by-word captions you can correct, editing styles, sound effects, four aspect ratios, and an XML timeline for Premiere Pro or DaVinci Resolve.', 'Caption templates in 118 languages, B-roll, transitions, zooms, sound effects, music, silence removal, translation on Pro and up.'],
          ],
          note: `Checked ${ALTERNATIVES_CHECKED_LABEL}. Submagic’s monthly prices are the higher figures on its pricing page, which also lists yearly billing; long videos clipped are capped at 3 hours each. Plans change, so check both pricing pages before you buy.`,
          sources: [
            { href: '/pricing', label: 'Clip Network pricing' },
            { href: '/docs', label: 'Clip Network help guide' },
            { href: 'https://www.submagic.co/pricing', label: 'Submagic pricing' },
            { href: 'https://www.submagic.co/features/magic-clips', label: 'Submagic Magic Clips' },
            { href: 'https://www.submagic.co/social-media-scheduler', label: 'Submagic scheduler' },
          ],
        },
        cta: 'Try one recording free',
      },
      {
        heading: 'Long videos per month',
        paragraphs: [
          'The difference shows in a month of streams. Twelve three-hour streams is twelve long videos. Submagic’s Starter plan clips five long videos a month and Pro fifteen, so a streamer who goes live three times a week needs Pro or Business for the clipping alone.',
          `Clip Network counts hours of footage analyzed and finished clips: Starter covers ${STARTER.monthlyAnalysisHours} hours and ${STARTER.monthlyClipLimit} clips a month, and only the clips you make count against the clip limit. Work out your own month on our [pricing](/pricing) page.`,
        ],
      },
      {
        heading: 'Use both',
        paragraphs: [
          'They also work together: clip the streams in Clip Network, then polish a clip in any editor. Clip Network exports an XML timeline and captions for Premiere Pro or DaVinci Resolve, and the [free clipping tool](/free-clipping-tool) page covers what the free plan includes.',
        ],
      },
    ],
    faqs: [
      { q: 'What is a Submagic alternative for long streams?', a: 'Clip Network follows Twitch, YouTube and Kick channels, clips each new recording with AI and posts the clips you approve. Its plans are built around hours of long recordings.' },
      { q: 'Is there a free Submagic alternative with no watermark?', a: `Clip Network’s Free plan includes ${FREE.monthlyClipLimit} clips a month, ${FREE.hdClips} of them with no watermark, and you can download or post them.` },
      { q: 'Does Submagic clip Twitch streams?', a: 'Its pages list uploads, Google Drive and YouTube links, and do not mention Twitch or Kick. Clip Network follows Twitch, YouTube and Kick channels.' },
      { q: 'Can Submagic post to X and Facebook?', a: 'Its scheduler page lists TikTok, Instagram and YouTube Shorts, with LinkedIn, Facebook and X coming soon. Clip Network posts to X, Facebook Reels, Instagram Reels and YouTube Shorts.' },
    ],
    related: ['/opus-clip-alternative', '/klap-alternative', '/free-clipping-tool', '/auto-clipper'],
    updated: ALTERNATIVES_CHECKED,
    competitors: [SUBMAGIC],
  },
  {
    path: '/youtube-clip-maker',
    title: 'YouTube clipper: free AI YouTube clip maker for Shorts',
    description: 'Free YouTube clipper and clip maker: paste a YouTube video or live replay link and AI cuts it into captioned vertical clips to download as MP4 or post to Shorts, TikTok and Reels.',
    label: 'YouTube',
    h1: 'YouTube clipper and clip maker',
    answer: `Clip Network is a YouTube clipper and clip maker: paste a YouTube video or live stream replay link, or follow the channel, and it transcribes the video, suggests the moments most likely to work as short clips and cuts them to vertical video with word-by-word captions and sound effects. Download each clip as an MP4, or approve it and post it to ${POSTS_TO}. The Free plan includes ${FREE.monthlyClipLimit} clips a month from links you paste; following a channel starts with Starter.`,
    steps: [
      { name: 'Paste the YouTube link', text: 'Paste a YouTube video or live replay link into the box on the dashboard, or add the channel so each new upload and replay is listed.' },
      { name: 'Review the moments', text: 'Clip Network transcribes the video and suggests clips with their timestamps. Keep, trim or replace any of them, or set a start and end yourself.' },
      { name: 'Frame and caption', text: 'Each clip is cut to 9:16 (or 1:1, 4:5 or 16:9) with captions timed to each word and sound effects on the cuts. Correct any caption before you approve.' },
      { name: 'Download or post', text: `Download the MP4, or approve the clip and post it to ${POSTS_TO}, at once or on a schedule.` },
    ],
    blocks: [
      {
        heading: 'YouTube’s Clip button or a clip maker?',
        paragraphs: [
          'YouTube has its own Clip button. It saves 5 to 60 seconds of a video as a link that plays that part of the original video on YouTube. It is quick for sharing a moment, but the result is not a file: you cannot download it, reframe it for a phone or post it as a Short, TikTok or Reel.',
          'A clip maker makes a new video from the moment: vertical, captioned and ready to post. The guide on [how to clip a YouTube video](/guides/how-to-clip-a-youtube-video) walks through both, step by step.',
        ],
      },
      {
        heading: 'What you can paste',
        paragraphs: [
          `Any YouTube video or live stream replay you have permission to clip: a podcast episode, a long talk, a gaming stream, a webinar. Your plan sets the longest recording clipped in one go, from ${FREE.maxRunHours} hour on Free up to ${ENTERPRISE.maxRecordingHours} hours on Enterprise; for a longer video, choose the part to clip.`,
        ],
        bullets: [
          'Single YouTube video and live replay links, on any plan',
          'Whole channels, so each new upload and replay is listed (and clipped automatically with auto-clip on)',
          'Twitch VODs, Kick VODs and long videos from Google Drive, Dropbox or a direct MP4 link',
        ],
        after: [
          'A broadcast that is still live is clipped once its replay is ready; clipping during the broadcast is [in testing](/live-clipping). For the Shorts side of the job, see the [YouTube Shorts maker](/youtube-live-clips) and the [YouTube Shorts size guide](/guides/youtube-shorts-size). To see which moments stand out before you sign up, paste the link into the free [stream moment finder](/moment-finder).',
        ],
      },
      {
        heading: 'Clip only what you may clip',
        paragraphs: [
          'Clip your own videos, videos from a channel that hired you, or channels whose clipping program allows it, and follow that program’s rules. Clip Network checks every clip against the rules you set (topics it must mention, words it must avoid, no clickbait captions, no added logos) before it can post.',
          'Clipping a channel every week? The [auto clipper](/auto-clipper) picks up each new recording without anyone pasting a link.',
        ],
      },
    ],
    faqs: [
      { q: 'Is there a free YouTube clip maker?', a: `Yes. Clip Network’s Free plan includes ${FREE.monthlyClipLimit} clips a month from YouTube videos and streams, with captions, ${FREE.hdClips} of them with no watermark. You can download the MP4s or post them.` },
      { q: 'How is this different from YouTube’s Clip button?', a: 'YouTube’s Clip button saves 5 to 60 seconds as a link to the original video. A clip maker makes a new vertical video file you can download and post as a Short, TikTok or Reel.' },
      { q: 'Can I clip a YouTube live stream?', a: 'Yes, from its replay. Once the broadcast ends, paste the replay link or follow the channel, and the replay is clipped like any other video.' },
      { q: 'Can I clip someone else’s YouTube video?', a: 'Only with permission: your own channel, a channel that hired you, or a creator whose clipping program allows it.' },
    ],
    related: ['/guides/how-to-clip-a-youtube-video', '/youtube-live-clips', '/guides/youtube-shorts-size', '/auto-clipper'],
    updated: HUB_UPDATED,
  },
  {
    path: '/kick-vod-clipper',
    title: 'Kick VOD clipper: turn Kick VODs into short clips',
    description: 'Paste a Kick VOD link or follow a Kick channel, and AI cuts each past stream into captioned vertical clips to download as MP4 or post to TikTok, YouTube Shorts and Reels.',
    label: 'Kick',
    h1: 'Kick VOD clipper',
    answer: `A Kick VOD is the saved recording of a past Kick stream, listed on the channel’s videos. Clip Network clips Kick VODs: paste one VOD link (kick.com/channel/videos/…) or follow the channel to have each new VOD picked up, and it suggests the best moments, cuts them to vertical video with word-by-word captions and sound effects, and lets you download each clip as an MP4 or post the ones you approve to ${POSTS_TO}.`,
    steps: [
      { name: 'Paste the VOD or add the channel', text: 'Paste a Kick VOD link into the box on the dashboard, or add the Kick channel so each new VOD is listed.' },
      SHARED_STEPS.pick,
      SHARED_STEPS.make,
      { name: 'Download or post', text: `Download each clip as an MP4, or approve it and post it to ${POSTS_TO}.` },
    ],
    blocks: [
      {
        heading: 'A clipper, not a VOD downloader',
        paragraphs: [
          'Many people searching for a Kick VOD downloader want the best moments as shorts, not a multi-hour file. Clip Network skips the download and the upload: it reads the VOD from Kick, picks the moments and gives you finished clips. It does not save the whole VOD as a file.',
          'If you do need the full broadcast, only download streams you own or have the rights to, and keep in mind that a VOD may not stay on the channel forever, so clip it while it is up.',
        ],
      },
      {
        heading: 'Long Kick streams',
        paragraphs: [
          `Kick streams often run for many hours. Your plan sets the longest recording clipped in one go: ${FREE.maxRunHours} hour on Free, ${STARTER.maxRecordingHours} hours on Starter and ${PRO.maxRecordingHours} on Pro. For a longer VOD, choose the part around the moment you want, and Clip Network suggests clips from that part.`,
          'Gaming and just-chatting streams frame differently. Set the framing once for the channel (facecam above gameplay, or a centred crop on the streamer) and every clip from it uses it.',
        ],
      },
      {
        heading: 'Every new Kick VOD, clipped',
        paragraphs: [
          'Follow the Kick channel and switch on auto-clip, and each new VOD is clipped as soon as it is available. Clips wait in the approval queue, or post on their own with Autopilot if they pass every brand check. The [auto clipper](/auto-clipper) explains how, [Kick clips to TikTok](/kick-clips-to-tiktok) covers posting, and the step-by-step guide shows [how to clip Kick streams for TikTok](/guides/how-to-clip-kick-streams-for-tiktok) by hand or automatically.',
        ],
      },
    ],
    faqs: [
      { q: 'What is a Kick VOD?', a: 'The saved recording of a past Kick stream, listed on the channel’s videos with a link like kick.com/channel/videos/…' },
      { q: 'Can Clip Network download a Kick VOD?', a: 'No. It makes clips from the VOD and lets you download each clip as an MP4. It does not save the full VOD as a file.' },
      { q: 'Can it clip every new Kick stream automatically?', a: 'Yes. Add the Kick channel and switch on auto-clip, and each new VOD is clipped once it is available.' },
      { q: 'Do I need permission to clip a Kick streamer?', a: 'Yes. Clip your own channel, a channel that hired you, or a streamer whose clipping program allows it.' },
    ],
    related: ['/kick-clips-to-tiktok', '/guides/how-to-clip-kick-streams-for-tiktok', '/auto-clipper', '/twitch-clip-maker'],
    updated: HUB_UPDATED,
  },
];

export const GUIDES: Guide[] = [
  {
    slug: 'what-is-stream-clipping',
    title: 'What is stream clipping? From recording to approved short',
    description: 'Stream clipping explained with a worked example: how a finished stream recording becomes a captioned, reviewed short on TikTok, Shorts and Reels, and what permission you need.',
    h1: 'What is stream clipping?',
    answer: 'Stream clipping is cutting the best moments of a finished live stream or long video into short vertical videos for TikTok, YouTube Shorts and Instagram Reels. A good clip is usually 15 to 60 seconds long, starts on the moment itself, has captions you can read with the sound off, is checked before it goes out and is posted with the creator’s permission.',
    published: UPDATED,
    updated: GUIDES_UPDATED,
    blocks: [
      {
        heading: 'Why clipping exists',
        paragraphs: [
          'A live stream can run for hours, but many people discover creators through short videos. Clips carry the best moments to people who would never sit through a full stream, and send some of them back to the channel.',
          'That is why streamers clip their own streams, hire editors to do it, and run clipping programs where independent clippers post clips under the creator’s rules. Agencies do the same work for several creators at once.',
        ],
      },
      {
        heading: 'From recording to approved short: one example',
        paragraphs: [
          'Here is one clip followed from start to finish. A streamer has finished a three-hour gaming stream and given their editor permission to clip it. The recording is now on the channel.',
        ],
        ordered: [
          'Start from the finished recording. Clipping works from the recording, not the live feed, so the whole stream is available to choose from. On Twitch that is the past broadcast (VOD); the guide to [turn Twitch VOD into TikTok clips](/guides/twitch-vod-to-tiktok) walks through that case.',
          'Choose the highlight. Around the two-hour mark the streamer reacts to a near-miss and chat explodes. The editor marks a 40-second window: start just before the play, end on the reaction. A tool can suggest moments like this from the transcript; a person still decides which ones are worth posting.',
          'Reframe and caption it. The wide gameplay frame becomes vertical 9:16 with the facecam on top and the gameplay below. Captions are timed to each word, and the editor fixes the one word the transcription misheard.',
          'Review it against the rules. The campaign requires the game’s name in each clip and bans clickbait titles. The first title, “You won’t BELIEVE this”, is flagged; the editor rewrites it to describe the play, and a reviewer approves the clip. The [clip approval workflow](/guides/clip-approval-workflow) guide follows a flagged clip through that handoff in detail.',
          'Publish it. The approved clip goes to the accounts the creator agreed to, now or at a scheduled time, with sponsorship disclosed where it applies.',
        ],
        after: [
          'Everything else in clipping is a variation of these five steps: more creators, more accounts, stricter rules or more automation.',
        ],
      },
      {
        heading: 'What makes a clip work',
        paragraphs: [
          'The first seconds decide whether someone keeps watching, so the clip should open on the moment, not the build-up. Captions matter because many people start watching with the sound off. And the clip has to make sense to someone who has never seen the streamer.',
        ],
      },
      {
        heading: 'Permission comes first',
        paragraphs: [
          'Clipping someone else’s stream without permission can get the clip taken down and the account penalised. Clip channels you own, channels whose owner asked you to, or streamers whose clipping program allows it, and follow that program’s rules.',
        ],
      },
      {
        heading: 'Clipping by platform',
        paragraphs: ['The steps are the same everywhere. What changes is where the recording lives and how vertical framing works for that kind of stream.'],
        bullets: [
          'Twitch: a [Twitch clip maker](/twitch-clip-maker) works from past broadcasts, and the guide to [turn Twitch VOD into TikTok clips](/guides/twitch-vod-to-tiktok) shows one recording end to end.',
          'YouTube: a [YouTube live stream clip maker](/youtube-live-clips) turns stream recordings and long videos into Shorts.',
          'Kick: [how to clip Kick streams for TikTok](/guides/how-to-clip-kick-streams-for-tiktok) covers the manual and the automatic route.',
        ],
      },
      {
        heading: 'Clipping as a team or agency',
        paragraphs: ['Once more than one person touches a clip, the handoffs matter as much as the editing.'],
        bullets: [
          '[Clipping agency software](/clipping-agency-software) keeps many creators, accounts and team roles in one workspace.',
          '[What is a clipping agency?](/guides/what-is-a-clipping-agency) explains how agencies work and are paid, for anyone hiring one.',
          'The [clipping campaign rules checklist](/guides/clipping-campaign-rules-checklist) covers what to agree before the first clip.',
          'The [clip approval workflow](/guides/clip-approval-workflow) shows how a flagged clip moves from editor to reviewer to publisher.',
          'To [auto post clips](/auto-post-clips) once they are approved, connect each account once and set where each creator’s clips go.',
        ],
      },
      {
        heading: 'Choosing a clipping tool',
        paragraphs: ['Tools differ mainly in where the video comes from, how much is automated and what happens before a clip is published.'],
        bullets: [
          'An [AI clipping tool](/ai-clipping-tool) suggests moments from a recording and does the framing and captions.',
          'A [free AI clipping tool](/free-clipping-tool) lets you test that on real recordings. Check its monthly limits and whether it adds a watermark.',
          'An [auto clipper](/auto-clipper) watches channels and clips each new recording without you starting it.',
          'A head-to-head such as [Clip Network vs OpusClip](/vs-opusclip) sets out when an editing-led tool fits better than a stream workflow, and the reverse.',
        ],
      },
    ],
    faqs: [
      { q: 'How long should a stream clip be?', a: 'Usually 15 to 60 seconds: long enough for the moment to land, short enough to watch to the end.' },
      { q: 'Is clipping someone else’s stream allowed?', a: 'Only with permission, such as a creator’s clipping program. Without it, clips can be taken down and accounts penalised.' },
      { q: 'What is a clipper?', a: 'Someone who cuts and posts clips of creators’ streams, often paid per view through a clipping program or campaign.' },
      { q: 'Can a stream be clipped while it is still live?', a: 'Most clipping workflows, Clip Network’s included, start from the finished recording, so the whole stream is available to choose from.' },
    ],
    related: ['/guides/twitch-vod-to-tiktok', '/guides/clip-approval-workflow', '/twitch-clip-maker', '/clipping-agency-software'],
  },
  {
    slug: 'twitch-vod-to-tiktok',
    title: 'How to turn a Twitch VOD into TikTok clips, step by step',
    description: 'Turn a Twitch VOD you have permission to use into a vertical, captioned TikTok clip: find the moment, frame it 9:16, caption it and post it. Plus what to do if you already have a Twitch clip.',
    h1: 'Turn a Twitch VOD into TikTok clips',
    answer: 'To turn a Twitch VOD into a TikTok clip, start from a past broadcast you have permission to use, find a 15 to 60 second moment, reframe it to vertical 9:16 with the facecam kept in frame, add captions timed to the words, then post it on TikTok with a caption that describes the moment. If you already have a Twitch clip, skip the search: reframe, caption and post that clip instead.',
    published: GUIDES_UPDATED,
    updated: GUIDES_UPDATED,
    blocks: [
      {
        heading: 'Before you start',
        paragraphs: [
          'You need permission and the recording. Clip your own channel, a channel that hired you, or a streamer whose clipping program allows it, and follow that program’s rules about which moments may be posted and how they are labelled.',
          'The recording is the past broadcast on the Twitch channel, with a link like twitch.tv/videos/ followed by a number. Twitch does not keep past broadcasts forever, and how long it keeps them depends on the account, so clip a stream while its VOD is still up, or save the part you need as a highlight first.',
        ],
      },
      {
        heading: 'Worked example: one moment from a three-hour VOD',
        paragraphs: ['A streamer finished a three-hour stream last night and asked you for a TikTok of the best moment. In Clip Network it goes like this:'],
        ordered: [
          'Paste the VOD link. Copy the past broadcast’s link (twitch.tv/videos/…) and paste it into the replay box on the dashboard. Clip Network checks its length against your plan.',
          `Pick the part to clip. Free clips ${FREE.maxRunHours} hour at a time (Starter ${STARTER.maxRecordingHours} hours, Pro ${PRO.maxRecordingHours}). For a longer VOD, choose a segment of at least 10 minutes around the moment you remember, here the hour from 1:30 to 2:30.`,
          'Review the suggested moments. Clip Network transcribes that segment and suggests clips with their timestamps. Keep the 40-second reaction at 1:52, trim its start so it opens on the play, and drop the rest.',
          'Frame it vertically. Choose 9:16 with the facecam on top and the gameplay below. Clip Network keeps that framing for later clips from the channel.',
          'Fix the captions. Captions are timed to each word. Read them once with the sound off and correct names or game terms the transcription got wrong.',
          'Post it, or download it. Approve the clip and send it to the connected TikTok account: it arrives in that account’s TikTok inbox, where you add the caption and finish the post in the TikTok app. Or download the MP4 and upload it yourself, with no social account connected.',
        ],
        after: [
          'The same approval can send the clip to YouTube Shorts and Instagram Reels too. For several VODs a week, a [Twitch clip maker](/twitch-clip-maker) that follows the channel saves pasting each link.',
        ],
      },
      {
        heading: 'Doing it by hand',
        paragraphs: ['Without a clipping tool, the same steps happen in a video editor:'],
        ordered: [
          'Get the past broadcast, or the part you need, with the creator’s permission.',
          'Cut the moment: open on the action, end before the energy drops.',
          'Change the canvas to 9:16 and stack the facecam above the gameplay, or crop to the speaker on a just-chatting stream.',
          'Add captions timed to the words and check them with the sound off.',
          'Export an MP4 and upload it in the TikTok app with a caption that describes the moment.',
        ],
      },
      {
        heading: 'If you already have a Twitch clip',
        paragraphs: [
          'A Twitch clip is a short piece someone already cut from the stream, with its own link. Starting from one is a different job: the moment is chosen, so the work is reframing it to 9:16, adding captions and posting, in whatever editor you use.',
          'Clip Network does not take Twitch clip links. It works from the full past broadcast, which is the better starting point when you want several clips from one stream or a moment nobody clipped live.',
        ],
      },
      {
        heading: 'Before you post',
        paragraphs: [
          'Check that the caption describes the moment truthfully, that sponsored moments are disclosed the way TikTok requires, and that the clip follows the creator’s rules. If several people work on one channel, the [clip approval workflow](/guides/clip-approval-workflow) shows how to review clips before they go out.',
          'For where this fits in the bigger picture, read the [stream clipping guide](/guides/what-is-stream-clipping). For other platforms, see the [YouTube live stream clip maker](/youtube-live-clips) and [how to clip Kick streams for TikTok](/guides/how-to-clip-kick-streams-for-tiktok).',
        ],
      },
    ],
    faqs: [
      { q: 'Can I turn any Twitch VOD into TikTok clips?', a: 'Only VODs you have permission to clip: your own channel, a channel that hired you, or a streamer whose clipping program allows it.' },
      { q: 'What aspect ratio should a TikTok clip be?', a: 'Vertical 9:16. For gaming streams, put the facecam above the gameplay so both stay readable on a phone.' },
      { q: 'Does Clip Network post to TikTok for me?', a: 'Approved clips are sent to the connected account’s TikTok inbox, where you finish the post in the TikTok app. You can also download the MP4.' },
      { q: 'Can I paste a Twitch clip link instead of a VOD?', a: 'Not in Clip Network: it works from the past broadcast (twitch.tv/videos/…). If you already have a Twitch clip, reframe and caption it in an editor.' },
    ],
    related: ['/twitch-clip-maker', '/guides/what-is-stream-clipping', '/guides/twitch-clip-to-mp4', '/guides/how-to-clip-kick-streams-for-tiktok'],
  },
  {
    slug: 'clip-approval-workflow',
    title: 'Clip approval workflow: editor, reviewer and publisher handoff',
    description: 'How a clip approval workflow works, with one flagged clip followed from editor to reviewer to publisher: the flag, the correction, the approval and the publishing decision.',
    h1: 'Clip approval workflow',
    answer: 'A clip approval workflow is the path every clip takes between being made and being published: an editor prepares it, automatic checks flag anything that breaks the campaign’s rules, a reviewer approves it, rejects it or sends it back with a note, and only approved clips are scheduled or posted. Deciding who does each step keeps a rushed clip off a client’s account.',
    published: GUIDES_UPDATED,
    updated: GUIDES_UPDATED,
    blocks: [
      {
        heading: 'Three roles, three decisions',
        paragraphs: ['Small teams often have one person in two roles. The decisions stay separate:'],
        bullets: [
          'Editor: makes the clip and fixes problems. Decides what the clip is.',
          'Reviewer: checks it against the campaign’s rules. Decides whether it may go out.',
          'Publisher: chooses the account and the time. Decides where and when it goes out.',
        ],
        after: [
          'The rules themselves belong in the [clipping campaign rules checklist](/guides/clipping-campaign-rules-checklist). This guide covers what happens to a clip once those rules exist.',
        ],
      },
      {
        heading: 'One flagged clip, start to finish',
        paragraphs: [
          'An agency clips a cooking streamer for a kitchenware sponsor. The campaign says each clip must mention the sponsor, bans the words “worst” and “scam”, and forbids clickbait titles. Here is one clip through the handoff:',
        ],
        ordered: [
          'The editor makes the clip: a 35-second moment where the streamer rescues a burnt sauce, titled “The WORST kitchen fail ever?!”.',
          'The check flags it. The title uses a banned word and reads as clickbait, and the sponsor is never mentioned. The clip is held back with each reason listed.',
          'The editor corrects it. The title becomes “Saving a burnt sauce in 30 seconds”, and the trim is extended by four seconds to include the streamer naming the pan. The new version is checked again, passes and goes back for review.',
          'The reviewer decides. They watch it once with the sound off, confirm the captions spell the sponsor’s name correctly and approve it. Had something still been wrong, they would reject it or request changes with a note for the editor.',
          'The publisher schedules it. The approved clip goes to the account the sponsor agreed to, in the evening slot, with the paid partnership disclosed.',
        ],
      },
      {
        heading: 'How it works in Clip Network',
        paragraphs: [
          'Each clip is checked against the creator’s or campaign’s rules: required topics, banned words, clickbait and logos. A clip that breaks a blocking rule cannot be approved until it is fixed, and a clip marked for review waits for a person.',
          'Approval is manual by default. Reviewers approve, reject or request changes from the approval queue, one clip at a time or in bulk. Owners, admins, members and operators can review and schedule. Editors fix clips, and each new version goes back for review. Viewers can only look. Each decision is recorded with who made it.',
          'Approved clips publish to the accounts set in the posting rules, at once or on a schedule. For TikTok, the approved clip is sent to the account’s TikTok inbox and finished in the TikTok app. See [auto post clips](/auto-post-clips) for the destinations and how to connect them.',
        ],
      },
      {
        heading: 'When Autopilot applies',
        paragraphs: [
          'Autopilot is off until it is turned on in the workspace settings. With it on, clips that pass every check can be approved for you, at once or after a wait of some hours so a person can still step in.',
        ],
        bullets: [
          'Clips flagged for review, or blocked by a rule, always wait for a person.',
          'Each social account can be left out of Autopilot, so a client’s main account can always need a human approval.',
          'Posting rules set a minimum brand score per account before a clip posts automatically.',
        ],
      },
      {
        heading: 'Choosing the setup for your team',
        paragraphs: [
          'A solo clipper can approve their own work from the queue. An agency with several editors usually keeps manual approval on client accounts and uses Autopilot only where a mistake is cheap. [Clipping agency software](/clipping-agency-software) covers running many creators this way, and the [stream clipping guide](/guides/what-is-stream-clipping) shows where review fits in the whole process.',
        ],
      },
    ],
    faqs: [
      { q: 'What is a clip approval workflow?', a: 'The steps a clip goes through between being made and being published: editing, automatic rule checks, a reviewer’s decision and scheduling.' },
      { q: 'Who should approve clips?', a: 'Someone other than the editor when the account belongs to a client. In Clip Network, owners, admins, members and operators can approve; editors and viewers cannot.' },
      { q: 'Can flagged clips be approved automatically?', a: 'No. In Clip Network, clips flagged by a check always wait for a person, even with Autopilot on.' },
      { q: 'What happens to a rejected clip?', a: 'It does not publish. A reviewer can request changes instead, with a note, and the editor fixes the clip and sends the new version back.' },
    ],
    related: ['/guides/clipping-campaign-rules-checklist', '/clipping-agency-software', '/auto-post-clips', '/guides/what-is-stream-clipping'],
  },
  {
    slug: 'how-to-start-a-clipping-agency',
    title: 'How to start a clipping agency: clients, workflow and tools',
    description: 'A practical guide to starting a clipping agency: picking a niche, getting permission and clients, building a review workflow, pricing and the tools you need.',
    h1: 'How to start a clipping agency',
    answer: 'To start a clipping agency, pick a niche of creators, get written permission to clip them, agree each client’s rules and pricing, set up a workflow where every clip is checked and approved before it posts, and report what each clip achieved. The work is finding moments, editing, checking and posting at a steady pace without breaking a client’s rules.',
    published: UPDATED,
    updated: UPDATED,
    blocks: [
      {
        heading: '1. Pick a niche',
        paragraphs: [
          'Gaming, just-chatting, podcasts and sports each need a different eye for moments and a different editing style. Starting in one niche lets you learn what works there and show examples that match the next client you pitch.',
          'Clients compare agencies on the questions in [what is a clipping agency](/guides/what-is-a-clipping-agency), so have answers ready, and [clipping pay rates](/guides/clipping-pay-rates) shows which categories pay the most per view.',
        ],
      },
      {
        heading: '2. Get permission in writing',
        paragraphs: [
          'Clip only creators who agreed to it. A short written agreement should cover which content you may clip, which accounts the clips go on, who owns those accounts and the clips, and how you are paid.',
        ],
      },
      {
        heading: '3. Write down each client’s rules',
        paragraphs: ['Every client has things a clip must and must not do. Capture them before the first clip:'],
        bullets: [
          'Topics or sponsors each clip must mention',
          'Words, subjects or people that are off limits',
          'Whether logos or watermarks may be added',
          'How titles may be written (no clickbait)',
          'Where the clips post and how often',
        ],
      },
      {
        heading: '4. Build a review workflow',
        paragraphs: [
          'As soon as more than one person edits, you need a place where clips wait for a check before they post, with the reason a clip was held back and a record of who approved what. This is what keeps one rushed clip from costing you a client.',
        ],
      },
      {
        heading: '5. Price it',
        paragraphs: [
          'Agencies commonly charge a monthly retainer per creator, a price per clip, or a share of view-based campaign payouts. Whichever you choose, tie it to something you can report: clips delivered, posts made, views earned.',
        ],
      },
      {
        heading: '6. Choose tools that scale',
        paragraphs: [
          `Clip Network is built for this: one workspace for many creators and accounts (${PRO.maxCreators} of each on Pro), brand rules checked on every clip, one approval queue with team roles, and posting to ${POSTS_TO}. ${PLAN_LINE}`,
        ],
      },
    ],
    faqs: [
      { q: 'Do I need permission to clip a streamer?', a: 'Yes. Clip only creators who agreed, ideally in writing, and follow any rules they set.' },
      { q: 'How do clipping agencies get paid?', a: 'Commonly a monthly retainer per creator, a price per clip, or a share of view-based campaign payouts.' },
      { q: 'How many creators can one person handle?', a: 'It depends on how many clips each creator needs and how much editing each takes. Tools that suggest moments, caption and post automatically raise that number.' },
    ],
    related: ['/clipping-agency-software', '/guides/clipping-campaign-rules-checklist', '/guides/what-is-stream-clipping', '/pricing'],
  },
  {
    slug: 'clipping-campaign-rules-checklist',
    title: 'Clipping campaign rules: a checklist before you post',
    description: 'A checklist of the rules to agree before a clipping campaign starts: permission, required topics, banned words, clickbait, logos, disclosure, accounts and reporting.',
    h1: 'Clipping campaign rules checklist',
    answer: 'Before a clipping campaign starts, agree in writing: who gave permission, which content may be clipped, the topics each clip must mention, banned words and subjects, the title rules (no clickbait), whether logos are allowed, how sponsorship is disclosed, which accounts clips post to, and how views are counted and reported.',
    published: UPDATED,
    updated: UPDATED,
    blocks: [
      {
        heading: 'Permission and scope',
        paragraphs: ['Settle what can be clipped before anyone opens an editor:'],
        bullets: [
          'Who owns the content and who approved the campaign',
          'Which streams, videos or dates are in scope',
          'Anything that must never be clipped (private moments, guests who did not agree)',
        ],
      },
      {
        heading: 'Content rules for every clip',
        paragraphs: ['These are the rules most often broken by accident, so make them checkable:'],
        bullets: [
          'Required topics: each clip mentions the game, product, show or sponsor',
          'Banned words and subjects: a list, not a feeling',
          'Titles: describe the moment truthfully, no clickbait',
          'Logos and watermarks: allowed or not',
          'Disclosure: how paid or sponsored clips are labelled on each platform',
        ],
      },
      {
        heading: 'Posting and reporting',
        paragraphs: ['Finally, agree where clips go and how success is measured:'],
        bullets: [
          'Which accounts clips post to, and who owns those accounts',
          'How often clips post',
          'How views are counted, over what period, and how they are reported',
          'What happens to a clip that breaks a rule after it is posted',
        ],
      },
      {
        heading: 'Making the rules enforce themselves',
        paragraphs: [
          'Rules on paper are only as good as the person checking each clip. In Clip Network the required topics, banned words, clickbait rule and logo rule are set on the creator or campaign, every clip is scored out of 100 against them, and a clip that breaks one cannot post.',
          'What happens after a rule flags a clip, who corrects it and who approves it, is covered in the [clip approval workflow](/guides/clip-approval-workflow). To [auto post clips](/auto-post-clips) that pass, connect each account once. The [stream clipping guide](/guides/what-is-stream-clipping) shows where rules fit in the whole workflow.',
        ],
      },
    ],
    faqs: [
      { q: 'What rules should a clipping campaign have?', a: 'Permission and scope, required topics, banned words, truthful titles, a logo rule, sponsorship disclosure, the accounts clips post to and how views are reported.' },
      { q: 'How do you stop off-brand clips from posting?', a: 'Make the rules checkable (lists of topics and words, a clear logo rule) and check every clip before it posts. Clip Network blocks clips that break a rule.' },
    ],
    related: ['/guides/clip-approval-workflow', '/clipping-campaigns', '/clipping-agency-software', '/guides/vyro-clipping'],
  },
  {
    slug: 'how-to-clip-kick-streams-for-tiktok',
    title: 'How to clip Kick streams for TikTok, Shorts and Reels',
    description: 'Step by step: find the moment in a Kick stream, reframe it for vertical video, caption it and post it to TikTok, YouTube Shorts and Instagram Reels, by hand or automatically.',
    h1: 'How to clip Kick streams for TikTok',
    answer: 'To clip a Kick stream for TikTok: open the stream recording, find a 15 to 60 second moment, reframe it to vertical 9:16 with the facecam kept in frame, add captions timed to the words, and post it with a truthful title, with the streamer’s permission. Clip Network can do this for every new recording on a Kick channel and post approved clips to TikTok for you.',
    published: UPDATED,
    updated: SEO_REFRESH,
    blocks: [
      {
        heading: 'Make a clip on Kick itself',
        paragraphs: ['Kick has its own clip tool, which is the quickest way to save one moment:'],
        bullets: [
          'Click the Clip icon on a live stream or a past broadcast (VOD), or press C',
          'Trim the clip and give it a title in the Create Clip window',
          'A Kick clip is 10 seconds to 3 minutes long, and you wait 60 seconds between clips',
          'Any clip can be downloaded as an MP4 when you view it',
        ],
        after: [
          'Kick saves each finished stream as a VOD automatically and keeps it for up to 30 days for verified streamers and 7 days for others, so clip a broadcast before it expires. Source: Kick Help Center, [how to create clips on Kick](https://help.kick.com/en/articles/7120566-how-to-create-clips-on-kick) and [stream replays (VODs)](https://help.kick.com/en/articles/7112432-kick-stream-replays-vods), checked December 14, 2026.',
          'A Kick clip is still horizontal 16:9. For TikTok it needs reframing and captions, by hand or with a tool, as below.',
        ],
      },
      {
        heading: 'By hand',
        paragraphs: ['The manual way works for a few clips a week:'],
        bullets: [
          'Open the stream recording on the Kick channel and note the start and end of the moment',
          'Cut that section in a video editor',
          'Change the canvas to 9:16; place the facecam on top and the gameplay below, or crop to the speaker',
          'Add captions timed to the words (many viewers start with the sound off)',
          'Export and upload to TikTok, then again to Shorts and Reels, with a title and the right disclosure',
        ],
      },
      {
        heading: 'With Clip Network',
        paragraphs: [
          'Add the Kick channel once with its framing, caption style and brand rules. For each new recording Clip Network suggests the strongest moments (or you set the times), makes captioned vertical clips with sound effects, scores them against your rules and publishes the ones you approve to the accounts you connected, at once or on a schedule. TikTok clips arrive in the account’s TikTok inbox, where you finish the post in the TikTok app.',
        ],
      },
      {
        heading: 'Before you post',
        paragraphs: [
          'Make sure you have the streamer’s permission (many run clipping programs with their own rules), that the title describes the moment truthfully, and that sponsored clips are disclosed the way each platform requires.',
          'To clip one Kick VOD without setting up the channel, paste its link into the [Kick VOD clipper](/kick-vod-clipper). Clipping Twitch too? The [Twitch clipper](/twitch-clip-maker) follows Twitch channels, and the guide to [turn Twitch VOD into TikTok clips](/guides/twitch-vod-to-tiktok) walks through one recording. The [stream clipping guide](/guides/what-is-stream-clipping) covers the workflow on every platform.',
        ],
      },
    ],
    faqs: [
      { q: 'What size should a TikTok clip be?', a: 'Vertical 9:16, usually 1080 by 1920 pixels.' },
      { q: 'How long should a Kick clip on TikTok be?', a: 'Usually 15 to 60 seconds. Start on the moment itself rather than the build-up.' },
      { q: 'How long can a clip made on Kick be?', a: 'Between 10 seconds and 3 minutes, according to the Kick Help Center, with a 60-second wait between clips.' },
      { q: 'How long does Kick keep VODs?', a: 'Up to 30 days for verified streamers and 7 days for other streamers, according to the Kick Help Center. Clip a broadcast before its VOD expires.' },
      { q: 'Can I download a Kick clip?', a: 'Yes. Kick lets you download any clip as an MP4 when you view it. It is still horizontal, so reframe it to 9:16 before posting to TikTok.' },
      { q: 'Can Kick clips be posted to TikTok automatically?', a: 'Partly. Clip Network sends approved clips to your connected TikTok account’s inbox, when you send them or at a scheduled time, and you finish the post in the TikTok app. Autopilot can approve clips that pass your brand rules.' },
    ],
    related: ['/kick-clips-to-tiktok', '/auto-post-clips', '/twitch-clip-maker', '/guides/what-is-stream-clipping'],
  },
  {
    slug: 'how-to-make-money-clipping',
    title: 'How to make money clipping: campaigns, rules and tools',
    description: 'How clippers earn money: where clipping campaigns come from, how view-based payouts usually work, the rules that get clips rejected, and the tools that let one person clip more.',
    h1: 'How to make money clipping',
    answer: 'Clippers make money by posting short clips of a creator’s or brand’s content under a clipping campaign that pays for results, usually per thousand verified views, or by working for a creator or agency for a fee. To earn steadily: join campaigns with clear rules, follow those rules on every clip, post consistently on TikTok, YouTube Shorts and Instagram Reels, and use tools that cut the time each clip takes.',
    published: UPDATED,
    updated: UPDATED,
    blocks: [
      {
        heading: 'Where clipping work comes from',
        paragraphs: ['Most paid clipping comes from three places:'],
        bullets: [
          'Clipping campaigns run by creators, podcasts or brands, often listed on marketplaces and creator platforms, that pay by verified views',
          'Creators and streamers who hire a regular clipper for a monthly fee or a price per clip',
          'Clipping agencies that hire clippers to work on their clients’ channels',
        ],
      },
      {
        heading: 'How payouts usually work',
        paragraphs: [
          'View-based campaigns set a rate per thousand views and count only views on clips that follow their rules, usually over a fixed period and from accounts you have registered with the campaign. Rates, minimums and payout schedules differ between campaigns, so read them before you start and keep a record of every clip you post.',
          'New to it? [How to start clipping for free](/guides/how-to-start-clipping-for-free) is the step-by-step plan. The most common rate is $1.00 per 1,000 views: [clipping pay rates](/guides/clipping-pay-rates) has the numbers by platform, and [Whop clipping campaigns](/guides/whop-clipping-campaigns) explains how the largest marketplace pays.',
        ],
      },
      {
        heading: 'Why clips get rejected',
        paragraphs: ['Campaigns refuse to pay for clips that break their rules. The common ones:'],
        bullets: [
          'Missing the required mention: the game, product, show or sponsor',
          'Banned words or subjects',
          'Clickbait titles that misdescribe the moment',
          'Added logos or watermarks where the campaign forbids them',
          'Missing sponsorship disclosure',
          'Clipping content the campaign does not cover',
        ],
      },
      {
        heading: 'Clip more in less time',
        paragraphs: [
          `Earnings scale with the number of good clips you post. Clip Network finds the strongest moments in Twitch, YouTube and Kick streams with AI, captions them, checks each one against the campaign’s rules (required topics, banned words, clickbait, logos) before it can post, and posts approved clips to ${POSTS_TO}. Free includes ${FREE.monthlyClipLimit} clips a month, ${FREE.hdClips} of them with no watermark.`,
        ],
      },
    ],
    faqs: [
      { q: 'How do clippers get paid?', a: 'Usually per thousand verified views through a clipping campaign, or a fee from a creator or agency they clip for.' },
      { q: 'Where do I find clipping campaigns?', a: 'Creators, podcasts and brands list them on creator marketplaces and their own channels; agencies also hire clippers directly.' },
      { q: 'Why was my clip not paid?', a: 'Most often it broke a campaign rule: a missing required mention, a banned word, a clickbait title, an added logo or missing disclosure.' },
      { q: 'Do I need permission to clip a creator?', a: 'Yes. Clip only content you have permission for, such as a creator’s own clipping campaign, and follow its rules.' },
    ],
    related: ['/guides/clipping-campaign-rules-checklist', '/free-clipping-tool', '/guides/clipping-websites-that-pay', '/clipping-campaigns'],
  },
  {
    slug: 'whop-clipping-campaigns',
    title: 'Whop clipping: how Content Rewards campaigns work and pay',
    description: 'How clipping on Whop works: joining a Content Rewards campaign, rates per 1,000 views, the 10% fee, payout rounds and limits, with November 2026 figures.',
    h1: 'Whop clipping, explained',
    answer: 'Whop clipping campaigns are the Content Rewards marketplace, where creators and brands list campaigns that pay clippers for short clips of their content, mostly per 1,000 views. Content Rewards is its own company and Whop processes the payouts. In November 2026 the median listed rate was $1.00 per 1,000 views, Content Rewards took a 10% fee on per-view pay, and pay came in rounds of 7 days of earning followed by a 3-day check for fake views.',
    published: RATES_CHECKED,
    updated: SEARCH_DATA_REFRESH_2,
    blocks: [
      {
        heading: 'How to join a Whop clipping campaign',
        paragraphs: ['The usual path, from campaign to payout:'],
        ordered: [
          'Pick a campaign and read its brief: what to clip, the rate, the platforms it counts, and the minimum and maximum payout per clip. Most campaigns need no application; in one November 2026 count, 502 of 559 did not.',
          'Make clips that follow the brief. Campaigns pay only for clips that keep their rules, so check each one before you post (the [campaign rules checklist](/guides/clipping-campaign-rules-checklist) lists the usual ones).',
          'Post on your own accounts and submit each clip the way the campaign asks.',
          'Get paid in rounds: 7 days of earning, then a 3-day check for fake views, about every 10 days until 30 days after you submit the clip.',
          'Cash out from $1 to a bank account, PayPal or a wallet. Whop processes the payouts.',
        ],
        figure: FIGURES.brief,
        after: ['You must be 18 or older. Content Rewards’ terms require the ad disclosure at the start of a video, and botting or buying views gets an account permanently banned.'],
      },
      {
        heading: 'What campaigns pay',
        paragraphs: [
          'Most campaigns pay per 1,000 verified views (CPM). Others pay a flat amount per post, or share a budget pool. In November 2026 the median listed rate was $1.00 per 1,000 views, and half of all campaigns listed between $1.00 and $2.00. These are the rates campaigns list, not what clippers end up earning. [Clipping pay rates](/guides/clipping-pay-rates) has the full numbers, by platform and campaign type.',
        ],
      },
      {
        heading: 'Fees and limits',
        paragraphs: ['Three things come between the listed rate and what you keep:'],
        bullets: [
          'A 10% creator fee on per-view pay: at $1.00 per 1,000 views you keep $0.90',
          'A minimum payout per clip, published by every campaign (the median was $2.00)',
          'A maximum payout per clip, also published by every campaign (the median was about $200), so one viral clip cannot use up the budget',
        ],
        figure: FIGURES.calculator,
        after: ['The [clipping pay calculator](/clipping-pay-calculator) works out one clip’s pay from these numbers. For MrBeast’s marketplace, see [Vyro clipping, explained](/guides/vyro-clipping).'],
      },
      {
        heading: 'Which platforms count',
        paragraphs: [
          'Each campaign lists the platforms it pays for. In November 2026, 651 of 707 per-view campaigns counted TikTok, 595 Instagram, 416 YouTube and 129 X. Posting the same clip on every platform a campaign counts is the simplest way to earn more from one clip.',
        ],
      },
      {
        heading: 'Clip more campaigns in less time',
        paragraphs: [
          `Clip Network finds the strongest moments in Twitch, YouTube and Kick streams with AI, captions them, checks every clip against your rules (required topics, banned words, clickbait, logos) before it can post, and posts approved clips to ${POSTS_TO}. It does not connect to Whop or submit clips for you. The [free plan](/free-clipping-tool) includes ${FREE.monthlyClipLimit} clips a month, ${FREE.hdClips} of them with no watermark.`,
        ],
        cta: 'Start free',
      },
    ],
    faqs: [
      { q: 'What is Whop clipping?', a: 'Making short clips of a creator’s or brand’s content and getting paid for their views through Content Rewards, a clipping marketplace whose payouts Whop processes.' },
      { q: 'Is Whop clipping legit?', a: 'The campaigns are real paid work: each publishes its rate and its minimum and maximum pay per clip, and Whop processes the payouts. Pay is not guaranteed. A clip that breaks the brief or stays under the campaign’s minimum earns nothing, and views are checked for bots before you are paid.' },
      { q: 'What are Whop clipping campaigns?', a: 'Campaigns on Content Rewards, a clipping marketplace whose payouts Whop processes. Creators and brands pay clippers for short clips of their content, mostly per 1,000 views.' },
      { q: 'How much do Whop clipping campaigns pay?', a: 'In November 2026 the median listed rate was $1.00 per 1,000 views, with half of campaigns between $1.00 and $2.00. A 10% fee comes off per-view pay.' },
      { q: 'How often do clippers get paid?', a: 'In rounds: 7 days of earning, then a 3-day check for fake views, about every 10 days until 30 days after the clip is submitted. Cash-outs start at $1.' },
      { q: 'Do I need to apply to a campaign?', a: 'Usually not. In one November 2026 count, 502 of 559 campaigns needed no application.' },
      { q: 'Does Clip Network work with Whop?', a: 'Not directly. Clip Network makes, checks and posts the clips; you submit them to the campaign yourself.' },
    ],
    related: ['/guides/clipping-websites-that-pay', '/guides/vyro-clipping', '/clipping-pay-calculator', '/clipping-campaigns'],
  },
  {
    slug: 'vyro-clipping',
    title: 'Vyro clipping: how MrBeast’s clipping platform works and pays',
    description: 'How Vyro clipping works for clippers: who runs it, how views are counted, per-1,000-view pay, the $10 weekly withdrawal, disclosure and botting rules, and how it compares with Content Rewards on Whop.',
    h1: 'Vyro clipping, explained',
    answer: 'Vyro is a clipping and UGC campaign platform unveiled by MrBeast in October 2025 and owned by Beast GCP, LLC. Brands fund campaigns that pay a rate per 1,000 verified views up to a budget cap; clippers post clips on their own TikTok, Instagram, YouTube Shorts or X accounts, submit the links on Vyro, and withdraw from $10 once a week through Stripe or PayPal. You must be 18 or older.',
    published: VYRO_CHECKED,
    updated: VYRO_CHECKED,
    blocks: [
      {
        heading: 'What Vyro is',
        paragraphs: [
          'Vyro is a marketplace where creators and brands run clipping campaigns: they upload long videos and a brief, and clippers cut short clips from them and post those clips on their own social accounts. MrBeast unveiled it in October 2025, and Mark Rober was among the first creators asking for clips. Vyro’s terms describe it as a service owned by Beast GCP, LLC.',
          'Brands set a rate per 1,000 verified views and a budget cap, with a minimum budget of $1,000. A campaign pays until its budget runs out, so the rate you see on a brief is the most a view can earn, not a promise of how many views will be paid.',
        ],
      },
      {
        heading: 'How it works for a clipper',
        paragraphs: ['From sign-up to payout, as Vyro’s creator page describes it:'],
        ordered: [
          'Sign up for free and connect the social accounts you will post from: TikTok, Instagram, YouTube Shorts or X. You must be 18 or older.',
          'Pick a campaign and read its brief: the rate per 1,000 views, the platforms, the minimum views before a post earns, and the content and disclosure rules.',
          'Make clips that follow the brief and post them on your own accounts.',
          'Submit each post’s link on Vyro. Views start counting from submission, even before review, and the count and pending earnings refresh hourly.',
          'When the campaign ends, Vyro runs a final view check and releases the pending earnings.',
          'Withdraw from $10, once a week, through Stripe or PayPal depending on your country.',
        ],
        figure: FIGURES.brief,
        after: [
          'Clip Network does not connect to Vyro or submit clips for you. It helps with steps 2 and 3: you write the brief’s rules into a campaign once, and every clip is checked against them before it can post.',
        ],
      },
      {
        heading: 'What Vyro pays',
        paragraphs: [
          'Campaigns list a rate per 1,000 views (CPM). Vyro’s own example: a $1 CPM and 100,000 counted views pays $100. Live listings in December 2026 included rates such as $2,000 per million views, which is $2 per 1,000. At launch, one campaign was reported paying $3 per 1,000 views, so treat any single figure you read as one campaign’s rate, not Vyro’s.',
          'Each campaign also sets a minimum number of views before a post starts earning. Vyro’s pages do not state a fee taken from clippers or a fixed maximum per clip; read both on each brief. The [clipping pay calculator](/clipping-pay-calculator) works out one clip’s pay from the rate, fee and limits you enter.',
        ],
        figure: FIGURES.calculator,
      },
      {
        heading: 'Rules that get posts rejected or accounts banned',
        paragraphs: ['Vyro reviews every submitted post against the campaign. The rules its own pages name:'],
        bullets: [
          'Missing the ad disclosure the brief asks for is a stated reason for rejection',
          'Posts that do not follow the brief are removed and not paid',
          'Botted or fraudulent views can get you permanently banned',
          'Vyro can suspend or cancel an account without notice, and disputes go to binding arbitration unless you opt out within 30 days',
          'Clippers are independent contractors, not employees',
        ],
        after: ['The [campaign rules checklist](/guides/clipping-campaign-rules-checklist) covers the rules most campaigns share, on Vyro and elsewhere.'],
      },
      {
        heading: 'Vyro and Content Rewards (Whop) compared',
        paragraphs: ['The two marketplaces clippers compare most, from each one’s own pages:'],
        table: {
          caption: 'Vyro and Content Rewards for clippers',
          columns: ['', 'Vyro', 'Content Rewards (Whop)'],
          rows: [
            ['Run by', 'Beast GCP, LLC', 'Content Rewards Inc.; Whop processes payouts'],
            ['Pay model', 'Per 1,000 verified views, until the budget runs out', 'Per 1,000 verified views, per post, retainer or pool'],
            ['Platforms', 'TikTok, Instagram, YouTube Shorts, X', 'Set by each campaign (mostly TikTok, Instagram, YouTube, X)'],
            ['Fee taken from clippers', 'Not stated on Vyro’s pages', '10% of what you earn'],
            ['When you can withdraw', 'From $10, once a week', 'From $1, after 7 days of earning and a 3-day hold'],
            ['Payout methods', 'Stripe or PayPal, depending on country', 'Bank account, through Whop'],
            ['Minimum age', '18', '18'],
          ],
          note: `Checked ${VYRO_CHECKED_LABEL} against each platform’s own pages. Campaign briefs can set stricter rules.`,
          sources: [
            { href: 'https://vyro.com/creators', label: 'Vyro, for creators' },
            { href: 'https://vyro.com/terms', label: 'Vyro terms (effective October 28, 2026)' },
            { href: 'https://vyro.com', label: 'Vyro, for brands' },
            { href: 'https://contentrewards.com/creators', label: 'Content Rewards, for creators' },
            { href: 'https://contentrewards.com/terms', label: 'Content Rewards creator terms' },
            { href: 'https://www.tubefilter.com/2025/10/14/mrbeast-vyro-clipping-platform-viewstats-expansion/', label: 'Tubefilter, October 14, 2025' },
          ],
        },
        after: ['[Whop clipping campaigns, explained](/guides/whop-clipping-campaigns) covers Content Rewards in detail.'],
      },
      {
        heading: 'Making more clips for the same campaigns',
        paragraphs: [
          `Most campaigns pay per view, so earnings grow with the number of clips that keep the rules. Clippers use AI clippers such as Clip Network, [OpusClip](/vs-opusclip), [Klap](/klap-alternative) or [Submagic](/submagic-alternative) to cut that time. Clip Network starts from Twitch, YouTube and Kick streams and long videos: paste a link and it finds the strongest moments, frames them vertically, captions every word, checks each clip against your campaign’s rules, and posts approved clips to ${POSTS_TO}. The [free plan](/free-clipping-tool) includes ${FREE.monthlyClipLimit} clips a month, ${FREE.hdClips} of them with no watermark.`,
        ],
        figure: FIGURES.paste,
        after: ['Clip Network is not affiliated with Vyro, MrBeast, Beast GCP, Content Rewards or Whop.'],
        cta: 'Start free',
      },
    ],
    faqs: [
      { q: 'What is Vyro?', a: 'A clipping and UGC campaign marketplace unveiled by MrBeast in October 2025 and owned by Beast GCP, LLC. Brands pay clippers per 1,000 verified views on clips posted to their own accounts.' },
      { q: 'How much does Vyro pay per 1,000 views?', a: 'Each campaign sets its own rate. Vyro’s example is $1 per 1,000 views ($100 for 100,000 views); live listings in December 2026 included $2 per 1,000.' },
      { q: 'When can I withdraw from Vyro?', a: 'Once a week, from $10, through Stripe or PayPal depending on your country. Earnings stay pending until the campaign ends and a final view check runs.' },
      { q: 'Do I need followers to clip on Vyro?', a: 'Vyro’s creator page states no follower minimum. You need to be 18 or older and connect the accounts you post from; each campaign sets a minimum number of views before a post earns.' },
      { q: 'Is Vyro the same as Whop clipping?', a: 'No. Vyro is owned by Beast GCP, LLC. Whop clipping campaigns run on Content Rewards, a separate company whose payouts Whop processes.' },
      { q: 'Does Clip Network work with Vyro?', a: 'Not directly. Clip Network makes, checks and posts the clips; you submit the links on Vyro yourself.' },
    ],
    related: ['/guides/whop-clipping-campaigns', '/clipping-pay-calculator', '/guides/clipping-pay-rates', '/guides/clipping-campaign-rules-checklist'],
  },
  {
    slug: 'clipping-pay-rates',
    title: 'Clipping pay rates: what campaigns pay per 1,000 views',
    description: 'What clipping campaigns pay in 2026: a median of $1.00 per 1,000 views, rates by platform and campaign type, fees and per-clip caps, and how to work out what a clip earns.',
    h1: 'Clipping pay rates per 1,000 views',
    answer: 'Clipping campaigns most often pay $1.00 per 1,000 views. In November 2026 the median listed rate across 707 live per-view campaigns on Content Rewards was $1.00 to $1.09, half of them listed between $1.00 and $2.00, and the most common rate was exactly $1.00. After a 10% fee, a clip with 50,000 counted views at $1.00 per 1,000 earns $45.',
    published: RATES_CHECKED,
    updated: RATES_CHECKED,
    blocks: [
      {
        heading: 'The typical rate',
        paragraphs: [
          'Most clipping campaigns pay per 1,000 verified views, written as CPM. In a November 2026 snapshot of 707 live campaigns, the median listed rate was $1.0875 per 1,000 views; a re-check a week later found $1.00 across 710 campaigns. 218 campaigns listed exactly $1.00, more than any other rate. Whop describes the average as about $1 per 1,000 views.',
          'These are listed rates. What a clipper earns is lower once fees, caps, minimums and unpaid views are counted.',
        ],
        table: {
          caption: 'Median listed rate per 1,000 views, November 2026',
          columns: ['Group', 'Campaigns', 'Median per 1,000 views'],
          rows: [
            ['All per-view campaigns', '707', '$1.00 to $1.09'],
            ['TikTok', '651', '$1.00'],
            ['Instagram', '595', '$1.20'],
            ['YouTube', '416', '$1.43'],
            ['X', '129', '$1.00'],
            ['Clipping only', '340', '$1.04'],
            ['UGC (filming for a brand)', '94', '$2.00'],
          ],
          note: 'Listed rates on Content Rewards campaigns, not earnings. A campaign can count several platforms, so the platform rows overlap.',
          sources: RATES_SOURCES,
        },
      },
      {
        heading: 'Work out what a clip earns',
        paragraphs: ['Four numbers decide it: counted views, the rate, the fee and the per-clip limits.'],
        ordered: [
          'Counted views: only views on clips that follow the campaign’s rules, on accounts and platforms it counts, within its window.',
          'Multiply by the rate: 50,000 views at $1.00 per 1,000 is $50.',
          'Take off the fee: Content Rewards keeps 10% of per-view pay, so $50 becomes $45.',
          'Apply the limits: every campaign sets a minimum and a maximum payout per clip. The median minimum was $2.00 and the median maximum about $200, so a clip with 500,000 views at $1.00 would usually stop at the cap.',
        ],
      },
      {
        heading: 'Why rates differ',
        paragraphs: ['Higher rates usually come with more work or a narrower audience:'],
        bullets: [
          'Platform: YouTube campaigns listed the highest median rate in the snapshot',
          'Campaign type: UGC, where you film yourself for a brand, paid about twice the median of plain clipping',
          'Rules: campaigns with strict briefs reject more clips, so a higher rate can earn less',
          'Caps: a low maximum per clip limits what one popular clip can earn',
        ],
      },
      {
        heading: 'Rates by category, and crypto',
        paragraphs: [
          'Campaigns list a category, and some categories pay more. In the November 2026 snapshot, technology and health campaigns had the highest median rates; music, entertainment and podcasts paid the typical $1.00.',
        ],
        table: {
          caption: 'Median listed rate per 1,000 views by campaign category, November 2026',
          columns: ['Category', 'Campaigns', 'Median per 1,000 views'],
          rows: [
            ['Technology', '25', '$2.00'],
            ['Health and wellness', '22', '$2.00'],
            ['Finance', '17', '$1.50'],
            ['Sports', '13', '$1.50'],
            ['Gaming', '28', '$1.41'],
            ['Lifestyle', '16', '$1.10'],
            ['Music', '105', '$1.00'],
            ['Entertainment', '105', '$1.00'],
            ['Podcasts', '15', '$1.00'],
          ],
          note: 'Categories as each campaign listed them; 122 campaigns listed none. Only categories with at least 10 campaigns are shown.',
          sources: [RATES_SOURCES[0]],
        },
        after: [
          'Crypto has no published median of its own: the snapshot files crypto projects under finance or technology, or under no category at all. Clipping agencies and marketplaces advertise crypto rates of several dollars per 1,000 views, but those are their own claims, not measured medians, so check a campaign’s terms rather than expect a premium.',
          'Crypto and other financial promotions also carry the strictest rules: a clear paid-promotion disclosure on every clip, no promises of returns, and each platform’s own limits on financial and crypto content. A clip that breaks them is rejected or removed, and earns nothing. The [campaign rules checklist](/guides/clipping-campaign-rules-checklist) covers disclosure.',
        ],
      },
      {
        heading: 'Earn more from the same streams',
        paragraphs: [
          'Try your own numbers in the [clipping pay calculator](/clipping-pay-calculator). At around $1 per 1,000 views, earnings come from volume: more good clips, on every platform a campaign counts, that keep its rules. [How to make money clipping](/guides/how-to-make-money-clipping) covers where the work comes from, and [Whop clipping campaigns](/guides/whop-clipping-campaigns) explains how the biggest marketplace pays.',
          `Clip Network finds the moments with AI, captions them, checks each clip against the campaign’s rules before it posts, and posts approved clips to ${POSTS_TO}. The [free plan](/free-clipping-tool) includes ${FREE.monthlyClipLimit} clips a month, ${FREE.hdClips} of them with no watermark.`,
        ],
        cta: 'Start free',
      },
    ],
    faqs: [
      { q: 'How much do clippers make per 1,000 views?', a: 'Most campaigns list $1.00 per 1,000 views. In November 2026 half of the campaigns on Content Rewards listed between $1.00 and $2.00, before a 10% fee.' },
      { q: 'How much does a clip with 100,000 views earn?', a: 'At $1.00 per 1,000 views, $100 before fees and $90 after a 10% fee, if all the views count and the campaign’s cap per clip is higher.' },
      { q: 'Which platform pays clippers the most?', a: 'In the November 2026 snapshot, YouTube campaigns had the highest median listed rate ($1.43 per 1,000 views), then Instagram ($1.20), TikTok and X ($1.00).' },
      { q: 'Are listed rates what clippers earn?', a: 'No. Fees, per-clip caps and minimums, and views that do not count all lower what a clip earns.' },
      { q: 'Do crypto clipping campaigns pay more?', a: 'Sometimes, but there is no published median for crypto. In November 2026 finance campaigns had a median of $1.50 per 1,000 views and technology $2.00, against $1.00 overall. Crypto clips also have the strictest disclosure rules.' },
    ],
    related: ['/clipping-pay-calculator', '/guides/whop-clipping-campaigns', '/guides/how-to-start-clipping-for-free', '/guides/clipping-websites-that-pay'],
  },
  {
    slug: 'what-is-a-clipping-agency',
    title: 'What is a clipping agency? How they work and how to choose one',
    description: 'What a clipping agency does, how agencies are paid (retainers, per clip, per 1,000 views), and the questions to ask before you hire one for a creator, brand or crypto project.',
    h1: 'What is a clipping agency?',
    answer: 'A clipping agency is a team that turns a creator’s or brand’s long videos and streams into short clips and posts them on TikTok, YouTube Shorts, Instagram Reels and X, usually from many accounts at once, to bring views and followers back to the original. Agencies are paid a monthly retainer, a price per clip, or per 1,000 views through a clipping campaign. Choose one by its permission and disclosure practice, how it checks clips before they post, and how it proves its views.',
    published: RATES_CHECKED,
    updated: RATES_CHECKED,
    blocks: [
      {
        heading: 'What a clipping agency does',
        paragraphs: ['The work is the same whatever the client:'],
        ordered: [
          'Watch or monitor the client’s streams, podcasts and videos for moments worth clipping.',
          'Cut each moment to a vertical short with captions and a hook.',
          'Check every clip against the client’s rules: required mentions, banned subjects, disclosure, logos.',
          'Post across the agency’s own clipping accounts, the client’s accounts, or a network of clippers.',
          'Report views, followers and clicks for each clip, so the client can see what worked.',
        ],
      },
      {
        heading: 'Agency, clipper or campaign?',
        paragraphs: ['There are three ways to get clips made, and they suit different budgets:'],
        table: {
          caption: 'Ways to get a creator or brand clipped',
          columns: ['', 'Clipping agency', 'Single clipper', 'Clipping campaign'],
          rows: [
            ['Who does the work', 'A managed team', 'One person', 'Many independent clippers'],
            ['How it is paid', 'Retainer, per clip or per view', 'Per clip or monthly fee', 'Per 1,000 verified views'],
            ['Who checks clips', 'The agency', 'You or the clipper', 'The campaign’s rules and review'],
            ['Best for', 'Brands wanting it done for them', 'One creator on a small budget', 'Reach from many accounts at once'],
          ],
          note: 'Many agencies also run clipping campaigns for their clients, so the lines overlap.',
        },
        after: [
          'Campaigns on marketplaces such as Content Rewards most often pay $1.00 per 1,000 views: [clipping pay rates](/guides/clipping-pay-rates) has the numbers, and [Whop clipping campaigns](/guides/whop-clipping-campaigns) explains how that marketplace works.',
        ],
      },
      {
        heading: 'How to choose a clipping agency',
        paragraphs: ['Ask every agency the same questions before you sign:'],
        bullets: [
          'Whose accounts do clips post on, and who keeps those accounts if you stop working together?',
          'How is each clip checked before it posts, and can you approve clips yourself?',
          'How are views counted, and how does the agency find and exclude fake or bought views?',
          'How does every clip disclose that it is a paid promotion?',
          'What does a month cost in total, including any per-view budget on top of the retainer?',
          'Can you see clips and results for a client like you, with that client’s permission?',
        ],
      },
      {
        heading: 'Crypto and finance clipping agencies',
        paragraphs: [
          'Crypto projects use clipping agencies to reach short-video audiences, and finance and technology campaigns list some of the highest rates per view. They also carry the strictest rules: a clear paid-promotion disclosure on every clip, no promises of returns, and each platform’s own limits on financial and crypto content. Ask a crypto clipping agency how it handles those rules before anything else; a clip that breaks them is removed, and its views are lost.',
        ],
      },
      {
        heading: 'Run it yourself instead',
        paragraphs: [
          `If you would rather keep clipping in-house, or you are building an agency, Clip Network does the mechanical part: it watches Twitch, YouTube and Kick channels, cuts and captions the best moments with AI, checks every clip against each client’s rules before it can post, and posts approved clips to ${POSTS_TO}. [Clipping agency software](/clipping-agency-software) covers the team features, and [how to start a clipping agency](/guides/how-to-start-a-clipping-agency) the business side.`,
        ],
        cta: 'Start free',
      },
    ],
    faqs: [
      { q: 'What is a clipping agency?', a: 'A team that turns a creator’s or brand’s long videos and streams into short clips and posts them across TikTok, YouTube Shorts, Instagram Reels and X to grow views and followers.' },
      { q: 'How much does a clipping agency cost?', a: 'Agencies charge a monthly retainer, a price per clip, or a budget paid per 1,000 views. Per-view campaigns most often pay clippers $1.00 per 1,000 views, before the agency’s own fee.' },
      { q: 'Is a clipping agency the same as a clipping campaign?', a: 'No. An agency is a team you hire; a campaign pays many independent clippers per view. Many agencies run campaigns for their clients.' },
      { q: 'What should a crypto project ask a clipping agency?', a: 'How every clip discloses the paid promotion, how it avoids promises of returns, how it follows each platform’s rules on crypto content, and how it excludes fake views.' },
    ],
    related: ['/clipping-agency-software', '/guides/how-to-start-a-clipping-agency', '/guides/clipping-pay-rates', '/clipping-campaigns'],
  },
  {
    slug: 'how-to-start-clipping-for-free',
    title: 'How to become a clipper and start clipping for free',
    description: 'Become a clipper without spending money: pick content you may clip, make clips with free tools, join campaigns that pay per view, and see what works.',
    h1: 'How to become a clipper, starting for free',
    answer: `To become a clipper, you cut the best moments of streams, podcasts or shows into short vertical videos and post them for a creator, brand or campaign that pays. You can start clipping for nothing: pick creators or campaigns that allow clipping, set up free TikTok, YouTube and Instagram accounts for your clips, make your first clips with a free tool, and join clipping campaigns that pay per 1,000 views and need no application. Clip Network’s Free plan includes ${FREE.monthlyClipLimit} clips a month, ${FREE.hdClips} of them with no watermark, enough to learn what works before you pay for anything.`,
    published: RATES_CHECKED,
    updated: SEARCH_DATA_REFRESH,
    blocks: [
      {
        heading: 'What a clipper does',
        paragraphs: [
          'A clipper watches long content, finds the moments worth sharing, and turns each into a short vertical video with captions. The creator gets reach, and the clipper gets paid, usually in one of two ways:',
        ],
        bullets: [
          'Per view: you join a [clipping campaign](/clipping-campaigns), post on your own accounts and earn a rate for every 1,000 counted views',
          'Per clip or per month: a streamer, podcaster or [clipping agency](/guides/what-is-a-clipping-agency) hires you to clip their content',
        ],
        after: ['Campaigns are the easier place to begin, because nobody has to hire you first, and the clips you make become a portfolio.'],
      },
      {
        heading: 'What you need',
        paragraphs: ['Nothing you have to buy:'],
        bullets: [
          'A computer or phone and a free account on each platform you will post to',
          'Content you have permission to clip: a creator who agreed to it, or a clipping campaign',
          'A free clipping tool to cut, caption and frame the clips',
          'An hour or two a day, at first',
        ],
      },
      {
        heading: 'Step by step',
        paragraphs: ['In order:'],
        ordered: [
          'Pick one niche you already watch, such as gaming, podcasts or sports. You will spot good moments faster in content you know.',
          'Find content you may clip. Many campaigns need no application: in one November 2026 count, 502 of 559 on the biggest marketplace did not. [Whop clipping campaigns](/guides/whop-clipping-campaigns) explains how they work.',
          'Make one account per platform for your clips, named for the niche or the creator, as the campaign allows.',
          `Make your first clips. With Clip Network, add the creator’s Twitch, YouTube or Kick channel, and AI picks the moments, frames them for vertical video and captions them. The Free plan includes ${FREE.monthlyClipLimit} clips a month from links you paste, ${FREE.hdClips} of them with no watermark; following a channel starts with Starter.`,
          'Check each clip against the campaign’s rules before you post: required mentions, banned words, disclosure. The [campaign rules checklist](/guides/clipping-campaign-rules-checklist) lists the usual ones.',
          'Post at a steady pace and submit each clip the way the campaign asks.',
          'After two weeks, look at which clips got views and make more like them.',
        ],
      },
      {
        heading: 'How to clip for a streamer',
        paragraphs: ['Working directly for one streamer is steadier than campaigns, but somebody has to say yes. What helps:'],
        ordered: [
          'Pick a streamer you already watch, and check whether they allow clips or run a clipping program.',
          'Make three to five clips from their recent streams and send them privately, before you post anything. Working from a full recording gives you more to choose from: the [Twitch clipper](/twitch-clip-maker) and [Kick VOD clipper](/kick-vod-clipper) start from a VOD link.',
          'Say what you would do each week: how many clips, on which accounts, and who approves them.',
          'Agree the pay and the permission in writing before you start.',
        ],
      },
      {
        heading: 'What you can expect to earn',
        paragraphs: [
          'Most campaigns pay about $1.00 per 1,000 views, so earnings come from volume: a clip with 50,000 counted views earns about $45 after a 10% fee. Work out your own numbers with the [clipping pay calculator](/clipping-pay-calculator), and see [clipping pay rates](/guides/clipping-pay-rates) for what campaigns pay by platform and category.',
          'Expect the first weeks to earn little while you learn which moments travel. That is normal, and it is why starting free matters.',
        ],
      },
      {
        heading: 'When to pay for tools',
        paragraphs: [
          `Pay only once the free limits hold you back, for example when you need more than ${FREE.monthlyClipLimit} clips a month or longer recordings. Clip Network’s Starter plan is $${STARTER.priceMonthlyUsd} a month for ${STARTER.monthlyClipLimit} clips; at $1.00 per 1,000 views it pays for itself once your clips reach about 32,000 counted views a month after fees. [How to make money clipping](/guides/how-to-make-money-clipping) covers growing from there.`,
        ],
        cta: 'Start free',
      },
    ],
    faqs: [
      { q: 'How do I become a clipper?', a: 'Pick a niche you know, find a campaign or creator that allows clipping, make short vertical clips with captions, post them, and submit them the way the campaign asks. You need no paid software to start.' },
      { q: 'Do I need followers to be a clipper?', a: 'Often not: many campaigns pay for the views on each clip, not for followers. Some set a minimum, so read the brief before you make clips for it.' },
      { q: 'Can you start clipping for free?', a: `Yes. Platform accounts are free, many campaigns need no application, and Clip Network’s Free plan includes ${FREE.monthlyClipLimit} clips a month, ${FREE.hdClips} of them with no watermark.` },
      { q: 'How do I clip for free with no watermark?', a: `Use a tool with watermark-free clips on its free plan. Clip Network’s Free plan has ${FREE.hdClips} a month in full HD with no watermark.` },
      { q: 'Do I need permission to clip someone?', a: 'Yes. Clip only content you have permission for, such as a creator who agreed to it or a clipping campaign, and follow its rules.' },
      { q: 'How long until I earn money clipping?', a: 'It varies with the niche and how many clips you post. Most campaigns pay about $1.00 per 1,000 views, so a few weeks of steady posting usually comes before the first payouts.' },
    ],
    related: ['/guides/how-to-make-money-clipping', '/guides/clipping-websites-that-pay', '/guides/whop-clipping-campaigns', '/free-clipping-tool'],
  },
  {
    slug: 'how-to-clip-a-youtube-video',
    title: 'How to clip a YouTube video: the Clip button and vertical clips',
    description: 'How to clip a YouTube video two ways: YouTube’s Clip button for a 5 to 60 second shareable link, or a clip maker for a vertical MP4 to post as a Short, TikTok or Reel.',
    h1: 'How to clip a YouTube video',
    answer: 'To clip a YouTube video, open it on YouTube, select Clip (the scissors icon under the player, or in the ⋯ menu), drag the selection to cover 5 to 60 seconds, add a title and share the clip’s link. That clip is a link that plays part of the original video on YouTube, not a file. To post the moment as a Short, TikTok or Reel, cut it into its own vertical video with a clip maker or editor instead.',
    published: HUB_UPDATED,
    updated: HUB_UPDATED,
    howTo: [
      { name: 'Open the video', text: 'Open the video on YouTube, on a computer or in the YouTube app.' },
      { name: 'Select Clip', text: 'Select Clip, the scissors icon under the player. If you do not see it, open the ⋯ menu.' },
      { name: 'Choose 5 to 60 seconds', text: 'Drag the edges of the selection to cover the moment, from 5 to 60 seconds.' },
      { name: 'Add a title', text: 'Give the clip a short title that describes the moment.' },
      { name: 'Share the link', text: 'Select Share clip and copy the link, or send it straight to an app.' },
    ],
    blocks: [
      {
        heading: 'Use YouTube’s Clip button',
        paragraphs: ['The quickest way to share one moment of a YouTube video:'],
        ordered: [
          'Open the video on YouTube, on a computer or in the YouTube app.',
          'Select Clip, the scissors icon under the player. If it is not in the row of buttons, open the ⋯ menu.',
          'Drag the edges of the selection to cover the moment, from 5 to 60 seconds.',
          'Add a short title that describes the moment.',
          'Select Share clip and copy the link, or send it to an app.',
        ],
        after: [
          'The button does not appear on every video: creators can switch clips off, and videos made for kids cannot be clipped. If it is missing, the creator has not allowed it.',
        ],
      },
      {
        heading: 'What a YouTube clip is, and is not',
        paragraphs: [
          'A YouTube clip is a link. Whoever opens it watches that part of the original video on YouTube, in the original horizontal frame, and the original creator gets the view. There is no download button, and if the original video is removed, the clip stops working.',
          'That makes the Clip button right for sharing a moment with a friend, and wrong for posting on other platforms. A Short, TikTok or Reel needs its own vertical video file, ideally with captions, because many people watch with the sound off.',
        ],
      },
      {
        heading: 'Clip a YouTube video for Shorts, TikTok or Reels',
        paragraphs: ['For a video you own or have permission to clip, a clip maker does the cutting, framing and captions. In Clip Network:'],
        ordered: [
          'Paste the YouTube video link into the box on the dashboard.',
          'Review the moments it suggests, with their timestamps. Keep, trim or replace them, or set a start and end yourself.',
          'Choose vertical 9:16. For a talking-head video, the crop follows the speaker; for gameplay, put the facecam above the game.',
          'Read the captions once with the sound off and correct names or terms the transcription got wrong.',
          `Download the MP4, or approve the clip and post it to ${POSTS_TO}.`,
        ],
        after: [
          `The Free plan includes ${FREE.monthlyClipLimit} clips a month, ${FREE.hdClips} of them with no watermark. The [YouTube clip maker](/youtube-clip-maker) page covers what you can paste, and the [YouTube Shorts size guide](/guides/youtube-shorts-size) the dimensions to export at.`,
        ],
        figure: FIGURES.paste,
      },
      {
        heading: 'Clipping a YouTube live stream',
        paragraphs: [
          'For a broadcast, wait for the replay. Once the live stream ends, its replay is a normal video, and you can clip it either way. If you clip the same channel every week, follow it in Clip Network and each new replay is listed, or clipped automatically with the [auto clipper](/auto-clipper). Clipping while the broadcast is still live is [in testing](/live-clipping).',
        ],
      },
      {
        heading: 'Permission comes first',
        paragraphs: [
          'Sharing a YouTube clip link is part of YouTube. Downloading someone else’s video and reposting a cut of it is not, and the post can be taken down. Clip your own videos, a channel that hired you, or a creator whose clipping program allows it, and follow that program’s rules. The [stream clipping guide](/guides/what-is-stream-clipping) covers permission in more detail.',
        ],
      },
    ],
    faqs: [
      { q: 'How long can a YouTube clip be?', a: 'Between 5 and 60 seconds, made with YouTube’s Clip button.' },
      { q: 'Can I download a YouTube clip?', a: 'No. A YouTube clip is a link to part of the original video. To get a file, cut the moment from a video you own or have permission to use with a clip maker or editor.' },
      { q: 'Why can’t I see the Clip button?', a: 'The creator may have switched clips off, or the video is made for kids. Check the ⋯ menu too, where the button sometimes sits.' },
      { q: 'How do I turn a YouTube video into a Short?', a: 'Cut the moment into a vertical 9:16 video of up to 3 minutes, add captions and upload it as a Short. A clip maker such as Clip Network does the cutting, framing and captions from the video link.' },
    ],
    related: ['/youtube-clip-maker', '/guides/youtube-shorts-size', '/youtube-live-clips', '/guides/what-is-stream-clipping'],
  },
  {
    slug: 'twitch-clip-to-mp4',
    title: 'Twitch clip to MP4: how to save a Twitch clip as a video file',
    description: 'How to turn a Twitch clip into an MP4: download your own channel’s clips from Twitch, what to do about someone else’s clip, and how to make vertical MP4 clips from a full VOD.',
    h1: 'Twitch clip to MP4',
    answer: 'If the clip is from your own channel, download it as an MP4 from Twitch: open the Creator Dashboard, go to Content, then Clips, choose the clip and select Download. For a clip from someone else’s channel, ask the streamer for the file or for permission first. To get several vertical MP4 clips from a stream rather than one horizontal clip, start from the full VOD with a clip maker.',
    published: HUB_UPDATED,
    updated: HUB_UPDATED,
    howTo: [
      { name: 'Open the Creator Dashboard', text: 'Sign in to Twitch with the channel’s account and open the Creator Dashboard.' },
      { name: 'Find the clip', text: 'Go to Content, then Clips, and find the clip in the list.' },
      { name: 'Download it', text: 'Open the clip’s options and select Download to save it as an MP4.' },
    ],
    blocks: [
      {
        heading: 'Download a clip from your own channel',
        paragraphs: ['Twitch’s download option sits in the channel’s Creator Dashboard:'],
        ordered: [
          'Sign in to Twitch with the channel’s account and open the Creator Dashboard.',
          'Go to Content, then Clips.',
          'Find the clip in the list (search or sort by date), open its options and select Download.',
        ],
        after: [
          'The file is an MP4 in the stream’s original frame, usually horizontal 16:9. Twitch moves its menus from time to time; if Download is not where described, check Twitch’s own help page on clips.',
        ],
      },
      {
        heading: 'A clip from someone else’s channel',
        paragraphs: [
          'Twitch’s download option is for the channel that owns the clip. Websites and browser extensions that save other people’s clips exist, but having the file is not the same as being allowed to repost it: a clip you post without permission can be taken down, and a clipping program may stop paying you.',
          'Ask the streamer, or check their clipping program: many share source files or say which clips may be reposted and how they must be labelled.',
        ],
      },
      {
        heading: 'One clip, or every good moment',
        paragraphs: [
          'A Twitch clip is up to 60 seconds that a viewer or the streamer cut during or after the stream. It is a good start for one moment, but it is horizontal and has no captions, so it still needs reframing for TikTok, Shorts or Reels.',
          'Starting from the full past broadcast (the VOD) gives you every moment of the stream, including ones nobody clipped. Clip Network works this way: paste the VOD link (twitch.tv/videos/…) or follow the channel, and it suggests the strongest moments and cuts each one to a vertical, captioned MP4. It does not take Twitch clip links.',
          'The [Twitch clipper](/twitch-clip-maker) page covers the details, and [turn a Twitch VOD into TikTok clips](/guides/twitch-vod-to-tiktok) walks through one VOD from start to posted clip.',
        ],
      },
      {
        heading: 'Make the MP4 ready for Shorts and TikTok',
        paragraphs: ['If you already have the clip as an MP4, in any video editor:'],
        ordered: [
          'Set the canvas to vertical 9:16, 1080 × 1920 pixels.',
          'Put the facecam above the gameplay, or crop to the streamer on a just-chatting stream.',
          'Add captions timed to the words, and keep them clear of the bottom of the frame where the app’s buttons sit.',
          'Export as MP4 and upload it with a caption that describes the moment.',
        ],
        after: ['The [YouTube Shorts size guide](/guides/youtube-shorts-size) lists the dimensions, which also suit TikTok and Reels.'],
      },
    ],
    faqs: [
      { q: 'Can I download a Twitch clip as an MP4?', a: 'Yes, for your own channel: in the Creator Dashboard, go to Content, then Clips, open the clip’s options and select Download.' },
      { q: 'Does Clip Network convert Twitch clip links to MP4?', a: 'No. It works from the full past broadcast (twitch.tv/videos/…) and gives you vertical, captioned MP4 clips of the moments you choose.' },
      { q: 'How long can a Twitch clip be?', a: 'Up to 60 seconds.' },
      { q: 'Can I repost someone else’s Twitch clip?', a: 'Only with the streamer’s permission, for example through their clipping program. Otherwise the post can be taken down.' },
    ],
    related: ['/twitch-clip-maker', '/guides/twitch-vod-to-tiktok', '/auto-clipper', '/guides/youtube-shorts-size'],
  },
  {
    slug: 'youtube-shorts-size',
    title: 'YouTube Shorts size: 1080 × 1920, 9:16 aspect ratio',
    description: 'YouTube Shorts size: vertical 9:16 at 1080 × 1920 pixels, up to 3 minutes long. What happens to square and horizontal video, and how to reframe a stream clip for Shorts.',
    h1: 'YouTube Shorts size and aspect ratio',
    answer: 'Make YouTube Shorts vertical, in a 9:16 aspect ratio at 1080 × 1920 pixels. A Short can be up to 3 minutes long, and YouTube also treats square (1:1) videos of up to 3 minutes as Shorts. A horizontal 16:9 video is published as a regular video, so reframe it to 9:16 before you upload.',
    published: HUB_UPDATED,
    updated: SEARCH_DATA_REFRESH,
    blocks: [
      {
        heading: 'YouTube Shorts dimensions',
        paragraphs: ['What to export for a Short:'],
        table: {
          caption: 'YouTube Shorts size, aspect ratio and length',
          columns: ['Setting', 'Use'],
          rows: [
            ['Aspect ratio', '9:16 vertical. Square 1:1 also counts as a Short.'],
            ['Resolution', '1080 × 1920 pixels'],
            ['Length', 'Up to 3 minutes'],
            ['File', 'MP4 is the usual choice'],
            ['Safe area', 'Keep captions and faces away from the bottom and the right edge, where the title and buttons sit'],
          ],
        },
      },
      {
        heading: 'Upload settings YouTube recommends',
        paragraphs: ['YouTube’s own help pages give the encoding settings for an upload. For a 1080 × 1920 Short:'],
        table: {
          caption: 'YouTube upload settings for a 1080p Short',
          columns: ['Setting', 'YouTube recommends'],
          rows: [
            ['Playback resolution', 'Shorts play at up to 1080p, so exporting larger adds file size, not sharpness'],
            ['Container', 'MP4, with the index at the front of the file (Fast Start)'],
            ['Video codec', 'H.264, High Profile, 4:2:0'],
            ['Audio', 'AAC-LC or Opus, 48 kHz'],
            ['Frame rate', 'The rate it was recorded at, such as 30 or 60 fps'],
            ['Bitrate at 1080p', '8 Mbps at 24 to 30 fps, 12 Mbps at 48 to 60 fps'],
            ['File size', 'Up to 256 GB or 12 hours, whichever is less'],
          ],
          note: 'Checked December 14, 2026 against YouTube Help. Square and vertical videos of up to 3 minutes count as Shorts for uploads from October 15, 2024; earlier uploads keep their format.',
          sources: [
            { href: 'https://support.google.com/youtube/answer/15424877', label: 'YouTube Help, upload YouTube Shorts' },
            { href: 'https://support.google.com/youtube/answer/10059070', label: 'YouTube Help, Shorts playback resolution' },
            { href: 'https://support.google.com/youtube/answer/1722171', label: 'YouTube Help, recommended upload encoding settings' },
            { href: 'https://support.google.com/youtube/answer/71673', label: 'YouTube Help, upload file size limit' },
          ],
        },
        after: [
          'TikTok and Instagram Reels use the same 9:16, 1080 × 1920 frame, so one export works for all three.',
        ],
      },
      {
        heading: 'YouTube video size compared with Shorts',
        paragraphs: ['A regular YouTube video is horizontal, 16:9, and 1920 × 1080 pixels (1080p) is the usual export. A Short at the same quality is that frame turned on its side:'],
        table: {
          caption: 'Regular YouTube video sizes and the same quality as a Short',
          columns: ['Quality', 'Regular video, 16:9', 'Short, 9:16'],
          rows: [
            ['720p', '1280 × 720', '720 × 1280'],
            ['1080p', '1920 × 1080', '1080 × 1920'],
            ['1440p', '2560 × 1440', 'Plays at up to 1080p'],
            ['2160p (4K)', '3840 × 2160', 'Plays at up to 1080p'],
          ],
          sources: [{ href: 'https://support.google.com/youtube/answer/6375112', label: 'YouTube Help, video resolution and aspect ratios' }],
        },
      },
      {
        heading: 'Square and horizontal video',
        paragraphs: [
          'YouTube counts an upload as a Short when it is up to 3 minutes long and square or taller. A horizontal 16:9 video of the same length is published as a regular video, and would show with wide bars if squeezed into a vertical feed.',
          'So a clip from a stream, a podcast or any landscape video needs reframing, not just trimming, before it becomes a Short.',
        ],
      },
      {
        heading: 'Reframing a stream for 9:16',
        paragraphs: ['Three common ways to fit a horizontal stream into a vertical frame:'],
        bullets: [
          'Split: facecam on top, gameplay below. Best for gaming streams with a camera.',
          'Centre crop: follow the speaker. Best for just-chatting, podcasts and talks.',
          'Fit with a background: the whole 16:9 frame in the middle, blurred or coloured above and below. Keeps everything, but small on a phone.',
        ],
        after: [
          'Clip Network sets the framing once per creator and makes every clip in 9:16, 1:1, 4:5 or 16:9, with captions timed to each word. The [YouTube Shorts maker](/youtube-live-clips) covers turning streams and long videos into Shorts, and [how to clip a YouTube video](/guides/how-to-clip-a-youtube-video) the steps from link to clip.',
        ],
      },
      {
        heading: 'Captions that survive the interface',
        paragraphs: [
          'Shorts autoplay, often muted, with the channel name, title and buttons on top of the video. Put captions in the middle third of the frame, two lines at most, with enough contrast to read over gameplay. Check the clip on a phone before you post.',
        ],
      },
    ],
    faqs: [
      { q: 'What size is a YouTube Short?', a: 'Vertical 9:16 at 1080 × 1920 pixels. Square 1:1 videos also count as Shorts.' },
      { q: 'What is the size of a regular YouTube video?', a: 'Horizontal 16:9, usually 1920 × 1080 pixels (1080p). 1280 × 720 is 720p, and 3840 × 2160 is 4K.' },
      { q: 'How long can a YouTube Short be?', a: 'Up to 3 minutes.' },
      { q: 'Can I upload a horizontal video as a Short?', a: 'A horizontal 16:9 video is published as a regular video. Reframe it to 9:16 (or square) to make it a Short.' },
      { q: 'Can YouTube Shorts be 4K?', a: 'You can upload 4K, but YouTube plays Shorts at up to 1080p, so a 1080 × 1920 export looks the same and uploads faster.' },
      { q: 'What frame rate and bitrate should a Short use?', a: 'Keep the frame rate it was recorded at, such as 30 or 60 fps. YouTube recommends 8 Mbps for 1080p at 30 fps and 12 Mbps at 60 fps.' },
      { q: 'Is the YouTube Shorts size the same as TikTok and Reels?', a: 'Yes. All three use a vertical 9:16 frame at 1080 × 1920 pixels.' },
    ],
    related: ['/youtube-live-clips', '/guides/how-to-clip-a-youtube-video', '/youtube-clip-maker', '/guides/twitch-vod-to-tiktok'],
  },
  {
    slug: 'clipping-websites-that-pay',
    title: 'Clipping websites that pay: campaign sites, platforms, agencies',
    description: 'Clipping websites compared by how they pay: campaign sites such as Content Rewards on Whop, platforms such as Vyro, streamers’ own programs and agencies.',
    h1: 'Clipping websites that pay',
    answer: 'Clippers find paid work in four places: campaign marketplaces such as Content Rewards (whose payouts Whop processes), where creators and brands pay per 1,000 views; creator-run platforms such as Vyro; streamers’ own clipping programs; and clipping agencies that pay per clip or a wage. On Content Rewards the median listed rate in November 2026 was $1.00 per 1,000 views, before a 10% fee.',
    published: HUB_UPDATED,
    updated: SEARCH_DATA_REFRESH_2,
    blocks: [
      {
        heading: 'Clipping campaign websites and other places that pay',
        paragraphs: [`Figures checked against each platform’s own pages, ${VYRO_CHECKED_LABEL}. Campaign briefs set their own rates and rules.`],
        table: {
          caption: 'Places clippers get paid, and how each pays',
          columns: ['Where', 'How it pays', 'What to check'],
          rows: [
            ['Content Rewards (Whop)', 'Mostly per 1,000 verified views; median listed rate $1.00 in November 2026. A 10% fee on per-view pay. Cash out from $1.', 'Minimum and maximum pay per clip, platforms allowed, payout rounds. See [Whop clipping campaigns](/guides/whop-clipping-campaigns).'],
            ['Vyro', 'Per 1,000 verified views, up to each campaign’s budget. Withdraw from $10 once a week.', 'Minimum views before a post earns, disclosure and botting rules. See [Vyro clipping](/guides/vyro-clipping).'],
            ['Streamers’ own programs', 'Set by the streamer: per view, per clip, or a share of a budget.', 'Which content may be clipped, how clips are labelled, how views are counted.'],
            ['Clipping agencies', 'Per clip, an hourly or monthly wage, or a share of what the agency earns.', 'Volume expected, who owns the accounts, when you are paid. See [what is a clipping agency](/guides/what-is-a-clipping-agency).'],
          ],
          sources: RATES_SOURCES,
        },
      },
      {
        heading: 'Which one to start with',
        paragraphs: [
          'Campaign marketplaces are the easiest start: no interview, a brief that says what pays, and pay that follows views. The catch is that pay depends on views you cannot promise, and clips that break the brief earn nothing.',
          'Agency work pays more predictably, per clip or as a wage, once you can show a portfolio. Many clippers do campaigns first, then use the clips that performed as their portfolio. [How to start clipping for free](/guides/how-to-start-clipping-for-free) lays out the first weeks.',
        ],
      },
      {
        heading: 'Work out what a clip pays',
        paragraphs: [
          'Per-view pay is rate × counted views ÷ 1,000, minus the fee, between the campaign’s minimum and maximum per clip. At $1.00 per 1,000 views and a 10% fee, a clip with 50,000 counted views pays $45. The [clipping pay calculator](/clipping-pay-calculator) does the sum for any campaign, and [clipping pay rates](/guides/clipping-pay-rates) shows what campaigns pay by platform.',
        ],
        figure: FIGURES.calculator,
      },
      {
        heading: 'Avoid the traps',
        paragraphs: ['Rules that get clips rejected or accounts banned:'],
        bullets: [
          'Clipping content you have no permission for, or that the campaign did not list',
          'Buying views or using bots: platforms check views before paying, and botted clips are not paid',
          'Missing a required disclosure on sponsored clips',
          'Misleading captions and thumbnails that the brief calls clickbait',
          'Signing up under 18: Content Rewards and Vyro both require clippers to be 18 or older',
          'Paying up front: be wary of any site or person that asks for money before you have earned',
        ],
        after: [
          'Most of the work is volume: more clips that keep the rules means more chances at views. Clip Network finds the moments in Twitch, YouTube and Kick streams, captions them and checks each clip against the campaign’s rules before it can post. It does not connect to Content Rewards or Vyro or submit clips for you. [How to make money clipping](/guides/how-to-make-money-clipping) covers the whole job.',
        ],
      },
    ],
    faqs: [
      { q: 'How do I get paid to clip streamers?', a: 'Join a campaign on a clipping marketplace, or the streamer’s own clipping program if they run one. Follow its brief, post the clips on your own accounts and submit them. Most campaigns pay per 1,000 counted views.' },
      { q: 'What is the best clipping website to earn money?', a: 'It depends on the campaigns you can find for content you like. Content Rewards on Whop lists campaigns from many creators and brands, Vyro runs campaigns funded by brands, and streamers’ own programs and agencies pay more steadily once you have a portfolio.' },
      { q: 'How much do clipping websites pay?', a: 'Most pay per 1,000 views. On Content Rewards the median listed rate in November 2026 was $1.00 per 1,000 views, before a 10% fee.' },
      { q: 'Do clipping websites take a fee?', a: 'Content Rewards takes 10% of per-view pay. Vyro’s pages do not state a fee taken from clippers. Be wary of any site that asks for money up front.' },
      { q: 'Can I make money clipping with no followers?', a: 'Yes. Campaigns pay for counted views on the clips you post, and Vyro’s creator page states no follower minimum. Each campaign sets a minimum number of views before a post earns.' },
    ],
    related: ['/guides/how-to-make-money-clipping', '/guides/clipping-pay-rates', '/guides/how-to-start-a-clipping-agency', '/guides/whop-clipping-campaigns'],
  },
];

export function landingPage(path: string): LandingPage | undefined {
  return LANDING_PAGES.find((p) => p.path === path);
}

export function guide(slug: string): Guide | undefined {
  return GUIDES.find((g) => g.slug === slug);
}

/** Title of any public page this content links to (landing page, guide or a core page). */
export function pageTitle(path: string): string {
  const core: Record<string, string> = { '/pricing': 'Pricing', '/product': 'How it works', '/features': 'Features', '/docs': 'Help guide', '/guides': 'Guides', '/clipping-pay-calculator': 'Clipping pay calculator', '/about': 'About Clip Network', '/moment-finder': 'Stream moment finder' };
  if (core[path]) return core[path];
  const lp = landingPage(path);
  if (lp) return lp.h1;
  const g = path.startsWith('/guides/') ? guide(path.slice('/guides/'.length)) : undefined;
  return g ? g.h1 : path;
}

/** BreadcrumbList for a page under the site root; `trail` is the path's pages after Home, in order. */
export function breadcrumbJsonLd(trail: { path: string; name: string }[]) {
  const url = siteUrl();
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [{ path: '/', name: 'Home' }, ...trail].map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.name,
      item: `${url}${item.path === '/' ? '' : item.path}`,
    })),
  };
}

/** The site's own app entity, as the home page publishes it, so pages can point at one product. */
function appEntity(origin: string) {
  return {
    '@type': 'SoftwareApplication',
    '@id': `${origin}/#app`,
    name: SITE_NAME,
    url: origin,
    applicationCategory: 'MultimediaApplication',
    operatingSystem: 'Web',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD', description: `Free plan: ${FREE.monthlyClipLimit} clips a month` },
    publisher: { '@id': `${origin}/#org` },
  };
}

/** A hub's map of pages as an ItemList, in the order the page shows them. */
function hubJsonLd(page: LandingPage, origin: string) {
  const paths = (page.hub ?? []).flatMap((g) => g.paths);
  return {
    '@type': 'ItemList',
    '@id': `${origin}${page.path}#hub`,
    name: `${page.h1}: pages and guides`,
    itemListElement: paths.map((path, i) => ({ '@type': 'ListItem', position: i + 1, url: `${origin}${path}`, name: pageTitle(path) })),
  };
}

/**
 * WebPage + HowTo for a landing page: the answer is the page's description, the steps its how-to. A comparison
 * page names every product it compares instead of a how-to; a hub page adds the list of pages under it.
 */
/** A schema.org date as a full ISO 8601 time with its zone: Google's Article check wants both, and a bare
 *  calendar day like 2026-12-11 is reported as an invalid datetime. Midnight UTC; a full time passes through. */
function isoDate(day: string): string {
  return day.includes('T') ? day : `${day}T00:00:00+00:00`;
}

export function landingJsonLd(page: LandingPage) {
  const origin = siteUrl();
  const url = `${origin}${page.path}`;
  if (page.comparison) {
    // One graph for the page: the page itself, every product it compares, and who published it. The site's
    // own entities keep the @ids the home page uses, so search engines can join the two.
    const others = page.competitors ?? [];
    return {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'WebPage',
          '@id': url,
          url,
          name: page.h1,
          headline: page.title,
          description: page.description,
          dateModified: isoDate(page.updated),
          inLanguage: 'en',
          isPartOf: { '@id': `${origin}/#site` },
          publisher: { '@id': `${origin}/#org` },
          about: [{ '@id': `${origin}/#app` }, ...others.map((c) => ({ '@id': `${c.url}#org` }))],
        },
        { '@type': 'Organization', '@id': `${origin}/#org`, name: SITE_NAME, url: origin },
        { '@type': 'WebSite', '@id': `${origin}/#site`, name: SITE_NAME, url: origin, publisher: { '@id': `${origin}/#org` } },
        appEntity(origin),
        // Each competitor is named as the company behind it, not as a SoftwareApplication: Google's software
        // rich result wants offers and ratings we cannot state for someone else's product, so an app node here
        // would only be flagged as invalid.
        ...others.map((c) => ({ '@type': 'Organization', '@id': `${c.url}#org`, name: c.name, url: c.url })),
      ],
    };
  }
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': page.hub ? 'CollectionPage' : 'WebPage',
        '@id': url,
        url,
        name: page.title,
        description: page.description,
        dateModified: isoDate(page.updated),
        inLanguage: 'en',
        isPartOf: { '@id': `${origin}/#site` },
        about: { '@id': `${origin}/#app` },
        ...(page.hub ? { mainEntity: { '@id': `${url}#hub` } } : {}),
      },
      appEntity(origin),
      {
        '@type': 'HowTo',
        name: page.h1,
        description: plainText(page.answer),
        step: page.steps.map((s, i) => ({ '@type': 'HowToStep', position: i + 1, name: s.name, text: s.text })),
      },
      ...(page.hub ? [hubJsonLd(page, origin)] : []),
    ],
  };
}

/** Article for a guide. */
export function guideJsonLd(g: Guide) {
  const url = siteUrl();
  const article = {
    '@type': 'Article',
    headline: g.title,
    description: g.description,
    url: `${url}/guides/${g.slug}`,
    mainEntityOfPage: `${url}/guides/${g.slug}`,
    datePublished: isoDate(g.published),
    dateModified: isoDate(g.updated),
    image: `${url}/guides/${g.slug}/opengraph-image`,
    author: { '@type': 'Organization', name: SITE_NAME, url, publishingPrinciples: `${url}/about#how-we-write` },
    publisher: { '@type': 'Organization', name: SITE_NAME, url, logo: { '@type': 'ImageObject', url: `${url}/brand/logo-512.png` } },
  };
  if (!g.howTo?.length) return { '@context': 'https://schema.org', ...article };
  return {
    '@context': 'https://schema.org',
    '@graph': [
      article,
      {
        '@type': 'HowTo',
        name: g.h1,
        description: g.answer,
        step: g.howTo.map((s, i) => ({ '@type': 'HowToStep', position: i + 1, name: s.name, text: s.text })),
      },
    ],
  };
}
