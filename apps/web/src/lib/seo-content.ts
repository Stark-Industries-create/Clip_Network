/**
 * Copy for the search landing pages (/twitch-clip-maker and the rest of LANDING_PATHS in lib/hosts.ts) and the
 * guides under /guides. One source for the page text, its FAQPage / Article / HowTo data and llms-full.txt, so
 * what search and answer engines read never drifts from what people see.
 *
 * Rule for every line here: only what the product does today (see public/llms.txt, /product and /docs). No
 * invented numbers, rankings or customer claims. Plan figures come from SAAS_PLANS.
 */
import { SAAS_PLANS } from '@clip-network/shared';
import type { LANDING_PATHS } from './hosts';
import { SITE_NAME, siteUrl, type Faq } from './site-content';

/** A comparison table: the first column names the row, the rest are one column per product or plan. */
export type BlockTable = { caption: string; columns: string[]; rows: string[][]; note?: string };
export type Block = { heading: string; paragraphs: string[]; bullets?: string[]; table?: BlockTable };

export type LandingPage = {
  path: (typeof LANDING_PATHS)[number];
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
};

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
};

const { FREE, STARTER, PRO, ENTERPRISE } = SAAS_PLANS;
const PLAN_LINE = `Free includes ${FREE.monthlyClipLimit} clips a month. Starter ($${STARTER.priceMonthlyUsd}/month) includes ${STARTER.monthlyClipLimit} clips and ${STARTER.maxCreators} creators, Pro ($${PRO.priceMonthlyUsd}/month) ${PRO.monthlyClipLimit} clips and ${PRO.maxCreators} creators, and Enterprise ($${ENTERPRISE.priceMonthlyUsd}/month) ${ENTERPRISE.monthlyClipLimit.toLocaleString('en-US')} clips and ${ENTERPRISE.maxCreators} creators.`;

const POSTS_TO = 'TikTok, YouTube Shorts, Instagram Reels, Facebook Reels and X';

const SHARED_STEPS = {
  add: { name: 'Add the channel', text: 'Paste the creator’s Twitch, YouTube or Kick channel on the Creators page and choose the framing, caption style, sound effects and brand rules for that creator.' },
  pick: { name: 'Pick or accept the moments', text: 'Each new recording is listed. Let Clip Network suggest the strongest moments, or set a start and end time and a hook title yourself.' },
  make: { name: 'Clip, caption and check', text: 'Each moment is cut to vertical video with word-by-word captions and sound effects, then scored out of 100 against your brand rules.' },
  approve: { name: 'Approve and post', text: `Approve clips in the queue (or let Autopilot approve the ones that pass), and they post to the ${POSTS_TO} accounts you connected, at once or on a schedule.` },
};

const UPDATED = '2026-12-04';

export const LANDING_PAGES: LandingPage[] = [
  {
    path: '/twitch-clip-maker',
    title: 'Twitch clip maker: turn Twitch streams into TikToks and Shorts',
    description: 'Clip Network is a Twitch clip maker that cuts stream recordings into captioned vertical clips with sound effects, checks your brand rules and posts approved clips to TikTok, Shorts and Reels.',
    label: 'Twitch',
    h1: 'Twitch clip maker for vertical video',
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
          'Captions timed to each spoken word, in one of 10 editing styles',
          'Sound effects (whooshes, pops, risers, booms) on the cuts',
          'A hook title on the clip if you add one',
        ],
      },
      {
        heading: 'From recording to posted clip',
        paragraphs: [
          'Clip Network works from the stream recording (the VOD) once it is available on the channel, not from the live feed. That gives it the whole stream to pick from, and nothing is cut while the streamer is still live.',
          'Each clip shows its status while it is made (waiting, in progress, ready or needs attention), and each post shows where and when it went live. A clip is never uploaded twice to the same account, even when a post is retried.',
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
    ],
    related: ['/kick-clips-to-tiktok', '/youtube-live-clips', '/auto-post-clips', '/guides/what-is-stream-clipping'],
    updated: UPDATED,
  },
  {
    path: '/kick-clips-to-tiktok',
    title: 'Kick clips to TikTok: clip Kick streams and post them',
    description: 'Turn Kick stream recordings into captioned vertical clips and post them to TikTok, YouTube Shorts and Instagram Reels after a brand check and your approval.',
    label: 'Kick',
    h1: 'Kick clips to TikTok, Shorts and Reels',
    answer: `To turn Kick streams into TikToks with Clip Network, add the Kick channel, let it suggest the best moments from each new recording (or pick them yourself), and approve the captioned vertical clips it makes. Approved clips post straight to the TikTok account you connected, and to YouTube Shorts, Instagram Reels, Facebook Reels and X if you connect those too.`,
    steps: [
      { name: 'Add the Kick channel', text: 'Paste the Kick channel link on the Creators page and set the framing, captions and brand rules for that streamer.' },
      SHARED_STEPS.pick,
      SHARED_STEPS.make,
      { name: 'Connect TikTok and approve', text: 'Connect the TikTok account once on the Social accounts page (you sign in on TikTok, so Clip Network never sees the password). Approved clips post there at once or on your schedule.' },
    ],
    blocks: [
      {
        heading: 'One place for Kick, Twitch and YouTube',
        paragraphs: [
          'Streamers often go live on more than one platform. Clip Network treats a Kick channel like any other creator: the same framing, caption styles, brand rules and approval queue, and the same posting rules deciding which social accounts each creator’s clips go to.',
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
      { q: 'Does it post to TikTok automatically?', a: 'It posts approved clips to the TikTok account you connected. Approval is manual by default; turn on Autopilot to approve clips that pass your brand rules.' },
      { q: 'Can I clip someone else’s Kick stream?', a: 'Only with the streamer’s permission. Many streamers run clipping programs with rules about what may be posted; put those rules into Clip Network’s brand checks.' },
      { q: 'How much does it cost?', a: PLAN_LINE },
    ],
    related: ['/twitch-clip-maker', '/auto-post-clips', '/guides/how-to-clip-kick-streams-for-tiktok', '/clipping-campaigns'],
    updated: UPDATED,
  },
  {
    path: '/youtube-live-clips',
    title: 'YouTube live stream clips: turn streams and long videos into Shorts',
    description: 'Clip Network cuts YouTube live streams and long videos into captioned vertical Shorts with sound effects, checks your brand rules and posts approved clips to YouTube Shorts, TikTok and Reels.',
    label: 'YouTube',
    h1: 'YouTube live streams to Shorts',
    answer: `Clip Network turns YouTube live stream recordings and long videos into vertical Shorts. Add the YouTube channel; for each new recording it suggests the best moments (or you choose them), adds word-by-word captions and sound effects, checks your brand rules and posts the clips you approve to YouTube Shorts and to TikTok, Instagram Reels, Facebook Reels and X.`,
    steps: [SHARED_STEPS.add, SHARED_STEPS.pick, SHARED_STEPS.make, SHARED_STEPS.approve],
    blocks: [
      {
        heading: 'Streams, podcasts and long videos',
        paragraphs: [
          'Anything long on the channel can become clips: a replay of a live stream, a podcast episode, a long talk. You can also paste a single replay link to clip just that video.',
          `Your plan sets how many hours of recordings are checked each month and the longest recording accepted, from ${FREE.maxRecordingHours} hours on Free up to ${ENTERPRISE.maxRecordingHours} hours on Enterprise.`,
        ],
      },
      {
        heading: 'Captions people can read with the sound off',
        paragraphs: [
          'Many Shorts are watched muted at first. Captions appear in time with each spoken word, in one of 10 editing styles, and sound effects land on the cuts for viewers who turn the sound on.',
        ],
      },
    ],
    faqs: [
      { q: 'Can it post the clips back to the same YouTube channel as Shorts?', a: 'Yes, if you connect that YouTube account on the Social accounts page. Clips can post to several accounts at once.' },
      { q: 'What formats can it make?', a: 'Vertical 9:16 for Shorts, TikTok and Reels, plus square 1:1, portrait 4:5 and landscape 16:9.' },
      { q: 'Is there a free plan?', a: PLAN_LINE },
    ],
    related: ['/twitch-clip-maker', '/kick-clips-to-tiktok', '/auto-post-clips', '/guides/what-is-stream-clipping'],
    updated: UPDATED,
  },
  {
    path: '/clipping-agency-software',
    title: 'Clipping agency software: many creators, brand rules, one approval queue',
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
        paragraphs: [
          'Clipping programs come with rules: topics each clip must mention, words that are off limits, no clickbait, no logos. Put them on the creator, and each clip is scored out of 100 against them. A clip that breaks a rule cannot post, and its page says which rule, so an editor can fix it.',
        ],
      },
      {
        heading: 'A record of who did what',
        paragraphs: [
          'Each clip keeps its status, its score and where and when it was posted, and the workspace keeps a history of who approved what. When a client asks what went out, the answer is on the Clips page.',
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
        paragraphs: [PLAN_LINE],
      },
    ],
    faqs: [
      { q: 'Can one workspace handle many clients?', a: `Yes. Pro holds up to ${PRO.maxCreators} creators and ${PRO.maxSocialAccounts} social accounts; Enterprise up to ${ENTERPRISE.maxCreators} of each.` },
      { q: 'Can clients see the clips without changing anything?', a: 'Yes. Invite them as viewers: they can see clips and their status but cannot approve, post or change settings.' },
      { q: 'Does anything post without a person approving it?', a: 'Not by default. Autopilot is optional, and even with it on, clips flagged by a brand check always wait for a person.' },
    ],
    related: ['/clipping-campaigns', '/auto-post-clips', '/guides/how-to-start-a-clipping-agency', '/guides/clipping-campaign-rules-checklist'],
    updated: UPDATED,
  },
  {
    path: '/clipping-campaigns',
    title: 'Clipping campaigns: brand-safe clips at scale',
    description: 'Run a clipping campaign without losing control: required topics, banned words, no clickbait and no logos are checked on every clip before it can post to TikTok, Shorts or Reels.',
    label: 'Campaigns',
    h1: 'Clipping campaigns that stay on brand',
    answer: 'A clipping campaign pays for short clips of a creator, show or brand to be posted across TikTok, YouTube Shorts and Instagram Reels. Clip Network keeps a campaign on brand: every clip is scored out of 100 against the campaign’s rules (topics it must mention, words it must avoid, no clickbait captions, no added logos) and a clip that breaks a rule cannot post.',
    steps: [
      { name: 'Write the rules once', text: 'Set the campaign’s required topics, banned words, clickbait rule and logo rule on the creator or campaign.' },
      SHARED_STEPS.pick,
      { name: 'Every clip is scored', text: 'Each clip is checked against the rules and scored out of 100; clips that fail are held back with the reason shown.' },
      SHARED_STEPS.approve,
    ],
    blocks: [
      {
        heading: 'What gets checked',
        paragraphs: ['The checks run before anything is posted:'],
        bullets: [
          'Required topics: the clip must mention at least one of them',
          'Banned words: any match blocks the clip',
          'Clickbait: misleading caption patterns are flagged',
          'Logos: blocked when the campaign does not allow added logos',
        ],
      },
      {
        heading: 'Speed without surprises',
        paragraphs: [
          'Autopilot approves clips that pass every check, at once or after a wait you choose, so a campaign can post steadily without someone watching the queue. Anything flagged still waits for a person.',
        ],
      },
    ],
    faqs: [
      { q: 'What is a clipping campaign?', a: 'A campaign where a creator, show or brand pays for short clips of its content to be posted across short-video platforms, often paid by views. The guide on campaign rules covers what to agree before it starts.' },
      { q: 'Can different campaigns have different rules?', a: 'Yes. Rules are set per creator or campaign, and every clip is checked against the rules of the creator it came from.' },
      { q: 'Is there a free plan?', a: PLAN_LINE },
    ],
    related: ['/clipping-agency-software', '/guides/clipping-campaign-rules-checklist', '/guides/what-is-stream-clipping', '/auto-post-clips'],
    updated: UPDATED,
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
      { q: 'Can I schedule posts?', a: 'Yes. Approved clips post at once or at the times you schedule.' },
    ],
    related: ['/kick-clips-to-tiktok', '/twitch-clip-maker', '/clipping-agency-software', '/guides/how-to-clip-kick-streams-for-tiktok'],
    updated: UPDATED,
  },
  {
    path: '/ai-clipping-tool',
    title: 'AI clipping tool and AI clipper for live streams',
    description: `An AI clipping tool and AI clipper for Twitch, YouTube and Kick: AI picks the best moments in each stream, captions them and posts them. Free for ${FREE.monthlyClipLimit} clips a month.`,
    label: 'AI clipping',
    h1: 'AI clipping tool for streams',
    answer: `Clip Network is an AI clipping tool for live streams and long videos. AI reads the transcript of each new recording on the Twitch, YouTube and Kick channels you add, picks the moments most likely to work as short clips, and cuts them to vertical video with word-by-word captions and sound effects. Clips carry no watermark on any plan. The Free plan includes ${FREE.monthlyClipLimit} clips a month, and the clips you approve post to ${POSTS_TO}.`,
    steps: [SHARED_STEPS.add, SHARED_STEPS.pick, SHARED_STEPS.make, SHARED_STEPS.approve],
    blocks: [
      {
        heading: 'How the AI picks moments',
        paragraphs: [
          'Each recording is transcribed, then language models score the candidate moments: a quick pass shortlists them, a stronger model reads each one with the conversation around it to choose where the clip should start (the setup) and end (the payoff), and the best moments are compared against each other. You see the suggestions with their timestamps and can keep, trim or replace any of them.',
        ],
      },
      {
        heading: 'What is free',
        paragraphs: [
          `The Free plan includes ${FREE.monthlyClipLimit} clips a month, ${FREE.monthlyAnalysisHours} hours of recordings checked a month, ${FREE.maxCreators} creators and ${FREE.maxSocialAccounts} social accounts, with captions, sound effects, brand checks, approval and posting included. No card is needed to start.`,
          'Clip Network adds no logo or watermark to clips on any plan, Free included.',
        ],
        bullets: [
          'AI moment picking from the full stream recording',
          'Captions timed to each spoken word, in one of 10 editing styles',
          'Vertical 9:16, square 1:1, portrait 4:5 and landscape 16:9',
          'Brand rule checks before anything posts',
          `Posting to ${POSTS_TO}`,
        ],
      },
      {
        heading: 'Built for streams, not just uploads',
        paragraphs: [
          'Many AI clipping tools start from a single video you upload. Clip Network watches the channels you add, so every new stream recording is clipped without uploading anything, and posting rules send each creator’s approved clips to the right accounts automatically.',
        ],
      },
      {
        heading: 'When you need more',
        paragraphs: [PLAN_LINE],
      },
    ],
    faqs: [
      { q: 'Is there a free AI clipping tool with no watermark?', a: `Yes. Clip Network’s Free plan includes ${FREE.monthlyClipLimit} AI-picked clips a month, and no plan adds a watermark or logo to clips.` },
      { q: 'How does the AI choose clips?', a: 'It transcribes the recording, and language models score candidate moments, choose a start and end for each, and compare the best ones. You can keep, trim or replace any suggestion.' },
      { q: 'Can it clip automatically?', a: 'Yes. Every new recording on the channels you add is clipped, and Autopilot can approve and post the clips that pass your brand rules. Clips flagged by a check always wait for a person.' },
      { q: 'Which streams does it work with?', a: 'Twitch, YouTube and Kick recordings, plus any single replay link you paste. It clips recordings, not the live feed.' },
    ],
    related: ['/free-clipping-tool', '/auto-clipper', '/twitch-clip-maker', '/opus-clip-alternative'],
    updated: UPDATED,
  },
  {
    path: '/free-clipping-tool',
    title: 'Free clipping tool with AI and no watermark',
    description: `A free AI clipping tool for streams: ${FREE.monthlyClipLimit} clips a month with captions, sound effects and posting, and no watermark on any plan. No card needed.`,
    label: 'Free',
    h1: 'Free clipping tool, no watermark',
    answer: `Clip Network has a free plan: ${FREE.monthlyClipLimit} AI-picked clips a month from Twitch, YouTube and Kick streams, with word-by-word captions, sound effects, brand checks and posting to ${POSTS_TO}. No plan adds a watermark or logo to your clips, the free one included, and no card is needed to start.`,
    steps: [SHARED_STEPS.add, SHARED_STEPS.pick, SHARED_STEPS.make, SHARED_STEPS.approve],
    blocks: [
      {
        heading: 'What the free plan includes',
        paragraphs: ['Free is the same product as the paid plans, with smaller limits:'],
        bullets: [
          `${FREE.monthlyClipLimit} clips a month`,
          `${FREE.monthlyAnalysisHours} hours of recordings checked a month, up to ${FREE.maxRecordingHours} hours per recording`,
          `${FREE.maxCreators} creators and ${FREE.maxSocialAccounts} social accounts`,
          'AI moment picking, word-by-word captions in 10 editing styles, sound effects',
          'Vertical 9:16, square 1:1, portrait 4:5 and landscape 16:9',
          'Brand rule checks, the approval queue and posting',
          'No watermark and no logo on any clip',
        ],
      },
      {
        heading: 'No watermark, on any plan',
        paragraphs: [
          'Many free clipping tools stamp their logo on every clip until you pay. Clip Network never adds a logo or watermark to a clip, on Free or any paid plan, so free clips are ready to post as they are.',
        ],
      },
      {
        heading: 'When free is not enough',
        paragraphs: [
          `The cheapest paid plan is Starter at $${STARTER.priceMonthlyUsd} a month for ${STARTER.monthlyClipLimit} clips and ${STARTER.maxCreators} creators. ${PLAN_LINE} You can cancel any time.`,
        ],
      },
    ],
    faqs: [
      { q: 'Is there a free AI clipping tool with no watermark?', a: `Yes. Clip Network’s Free plan includes ${FREE.monthlyClipLimit} AI-picked clips a month, and no plan adds a watermark.` },
      { q: 'Do I need a card for the free plan?', a: 'No. Create a workspace and start clipping; you only add payment details if you upgrade.' },
      { q: 'What is the cheapest paid plan?', a: `Starter, at $${STARTER.priceMonthlyUsd} a month for ${STARTER.monthlyClipLimit} clips and ${STARTER.maxCreators} creators.` },
      { q: 'Can free clips be posted automatically?', a: `Yes. Connect up to ${FREE.maxSocialAccounts} social accounts on Free; approved clips post at once or on a schedule.` },
    ],
    related: ['/ai-clipping-tool', '/auto-clipper', '/pricing', '/opus-clip-alternative'],
    updated: UPDATED,
  },
  {
    path: '/auto-clipper',
    title: 'Auto clipper: automatically clip every stream',
    description: 'An auto clipper for Twitch, YouTube and Kick: turn on auto-clip and every new stream recording is clipped, captioned, checked and queued, or posted, without uploading anything.',
    label: 'Auto clip',
    h1: 'Auto clipper for every stream',
    answer: `Clip Network is an auto clipper: switch on “Auto-clip my next stream” for a channel and every new Twitch, YouTube or Kick recording is clipped automatically. AI picks the moments, each clip is captioned and checked against your brand rules, and clips wait for approval or, with Autopilot on, post themselves to ${POSTS_TO}.`,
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
        ],
      },
      {
        heading: 'Automatic, but never careless',
        paragraphs: [
          'Every automatic clip is scored out of 100 against the creator’s brand rules. Clips that break a rule are held back with the reason shown, and flagged clips always wait for a person, even with Autopilot on. A clip is never posted twice to the same account.',
        ],
      },
      {
        heading: 'Fits a plan’s limits',
        paragraphs: [`Auto clipping counts towards your plan’s monthly clips and recording hours. ${PLAN_LINE}`],
      },
    ],
    faqs: [
      { q: 'What is an auto clipper?', a: 'A tool that makes short clips from long videos or streams without you choosing each moment. Clip Network does it for every new recording on the channels you watch.' },
      { q: 'Does it clip streams while they are live?', a: 'No. It clips each recording once it is on the channel, so it can choose from the whole stream.' },
      { q: 'Can auto clips post on their own?', a: 'Yes, with Autopilot on. Clips that pass every brand check are approved and posted; flagged clips always wait for a person.' },
    ],
    related: ['/ai-clipping-tool', '/auto-post-clips', '/twitch-clip-maker', '/free-clipping-tool'],
    updated: UPDATED,
  },
  {
    path: '/opus-clip-alternative',
    title: 'Opus Clip alternative for streamers and clipping teams',
    description: 'Looking for an Opus Clip alternative? Clip Network clips Twitch, YouTube and Kick streams automatically, checks brand rules, runs a team approval queue and posts to TikTok, Shorts and Reels.',
    label: 'Compare',
    h1: 'An Opus Clip alternative for streams',
    answer: `If you are comparing Opus Clip alternatives, Clip Network is built for clipping streams at volume: it watches Twitch, YouTube and Kick channels and clips every new recording automatically, scores each clip against brand rules before it can post, gives a team one approval queue with roles, and posts approved clips to ${POSTS_TO}. Free includes ${FREE.monthlyClipLimit} clips a month with no watermark.`,
    steps: [SHARED_STEPS.add, SHARED_STEPS.pick, SHARED_STEPS.make, SHARED_STEPS.approve],
    blocks: [
      {
        heading: 'When Clip Network is the better fit',
        paragraphs: ['Choose Clip Network if most of these describe you:'],
        bullets: [
          'You clip live streams (Twitch, Kick, YouTube Live) every day, not the odd upload',
          'You clip many creators and post to many accounts',
          'Clients or campaigns give you rules each clip must follow',
          'More than one person edits or approves clips',
          'You want clips posted, on a schedule, without downloading and re-uploading',
        ],
      },
      {
        heading: 'Side by side',
        paragraphs: [
          'The two tools meter differently. Opus Clip counts the minutes of video you process. Clip Network counts the clips it makes and the hours of recordings it checks, so a long stream costs hours, not a pile of minutes.',
        ],
        table: {
          caption: 'Clip Network and Opus Clip plans compared',
          columns: ['', 'Clip Network', 'Opus Clip'],
          rows: [
            ['Free plan', `${FREE.monthlyClipLimit} clips and ${FREE.monthlyAnalysisHours} hours of recordings a month, no watermark`, '60 processing minutes a month, watermarked, exports kept 3 days'],
            [`$${STARTER.priceMonthlyUsd} a month`, `Starter: ${STARTER.monthlyClipLimit} clips, ${STARTER.monthlyAnalysisHours} hours of recordings`, 'Pro: 300 processing minutes (5 hours)'],
            [`Footage per $1 at $${STARTER.priceMonthlyUsd}`, `${Math.round((STARTER.monthlyAnalysisHours * 60) / STARTER.priceMonthlyUsd)} minutes`, `${Math.round(300 / 29)} minutes`],
            ['Cheapest paid plan', `$${STARTER.priceMonthlyUsd} (Starter)`, '$15 (Starter, 150 processing minutes)'],
            ['Longest recording', `${FREE.maxRecordingHours} h Free, ${STARTER.maxRecordingHours} h Starter, ${PRO.maxRecordingHours} h Pro, ${ENTERPRISE.maxRecordingHours} h Enterprise`, 'Uploads up to 10 GB (Free, Starter) or 30 GB (Pro)'],
            ['New streams clipped on their own', 'Yes: watches Twitch, YouTube and Kick channels', 'No: you paste each link or upload each file'],
            ['Brand rules checked on every clip', 'Yes, scored out of 100 before a clip can post', 'Brand templates for the look (1 on Free and Starter, up to 4 on Pro)'],
            ['Team', 'Approval queue with owner, admin, member and viewer roles', 'Team workspace on Pro, up to 4 users'],
            ['Accounts to post to', `${FREE.maxSocialAccounts} Free, ${STARTER.maxSocialAccounts} Starter, ${PRO.maxSocialAccounts} Pro, ${ENTERPRISE.maxSocialAccounts} Enterprise`, 'Scheduler on Pro; several profiles per platform on Pro'],
            ['Formats', 'Four formats, 10 editing styles, word-by-word captions, sound effects', '9:16 on Free and Starter; 9:16, 1:1 and 16:9 on Pro'],
          ],
          note: 'Opus Clip figures from opus.pro/pricing and its help center, checked December 4, 2026. Plans change; check their page before you decide.',
        },
      },
      {
        heading: 'The math for long streams',
        paragraphs: [
          `Twenty 4-hour streams make 80 hours of footage a month. Opus Clip Pro processes 5 hours a month, and each extra pack adds 5 more. Clip Network Pro checks ${PRO.monthlyAnalysisHours} hours a month for $${PRO.priceMonthlyUsd} and takes recordings up to ${PRO.maxRecordingHours} hours long, so the whole month fits in one plan.`,
        ],
      },
      {
        heading: 'Where Opus Clip is the better fit',
        paragraphs: ['Choose Opus Clip if you mostly need:'],
        bullets: [
          'A lower entry price for a few short uploads a month ($15 Starter)',
          'Uploads over 2 GB, or importing straight from Zoom or Vimeo',
        ],
      },
      {
        heading: 'What you get',
        paragraphs: [
          'Channel watching that clips each new recording, AI moment picking from the transcript, word-by-word captions in 10 editing styles, sound effects, pause and filler-word removal, four formats, a timeline export for Premiere Pro and DaVinci Resolve, brand checks scored out of 100, an approval queue with owner, admin, member and viewer roles, posting rules per creator and account, Autopilot for clips that pass every check, and an API for agencies with their own tools.',
        ],
      },
      {
        heading: 'Try it side by side',
        paragraphs: [
          `The fairest test is your own stream. Clip one recording in both tools and compare the moments, captions and how long it took to get them posted. Clip Network’s Free plan covers ${FREE.monthlyClipLimit} clips a month with no watermark. Opus Clip is a trademark of its owner; Clip Network is not affiliated with it.`,
        ],
      },
    ],
    faqs: [
      { q: 'What is a good Opus Clip alternative for Twitch streamers?', a: 'Clip Network: it watches Twitch, YouTube and Kick channels, clips every new stream recording automatically, and posts approved clips to TikTok, Shorts and Reels.' },
      { q: 'Is there a free Opus Clip alternative with no watermark?', a: `Clip Network’s Free plan includes ${FREE.monthlyClipLimit} AI-picked clips a month and adds no watermark on any plan.` },
      { q: 'Which is better for clipping agencies?', a: 'Clip Network is built for agencies: many creators and accounts in one workspace, brand rules per client checked on every clip, and a team approval queue.' },
      { q: 'Is Clip Network cheaper than Opus Clip?', a: `For long streams, yes: $${STARTER.priceMonthlyUsd} a month checks ${STARTER.monthlyAnalysisHours} hours of recordings on Clip Network, while Opus Clip’s $29 Pro plan processes 5 hours. For a few short uploads a month, Opus Clip’s $15 Starter plan costs less.` },
    ],
    related: ['/vizard-alternative', '/clipping-agency-software', '/free-clipping-tool', '/ai-clipping-tool'],
    updated: UPDATED,
  },
  {
    path: '/vizard-alternative',
    title: 'Vizard alternative for clipping live streams',
    description: 'Looking for a Vizard alternative? Clip Network turns Twitch, YouTube and Kick streams into captioned clips automatically, checks brand rules and posts approved clips to TikTok, Shorts and Reels.',
    label: 'Compare',
    h1: 'A Vizard alternative for streams',
    answer: `If you are looking for a Vizard alternative for stream content, Clip Network clips Twitch, YouTube and Kick recordings automatically as they appear on the channel, picks moments with AI, adds word-by-word captions and sound effects, checks every clip against your brand rules and posts the clips you approve to ${POSTS_TO}. Free includes ${FREE.monthlyClipLimit} clips a month with no watermark.`,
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
          `Run the same recording through both and judge the moments, captions and time to posting. Clip Network’s Free plan includes ${FREE.monthlyClipLimit} clips a month with no watermark. Vizard is a trademark of its owner; Clip Network is not affiliated with it.`,
        ],
      },
    ],
    faqs: [
      { q: 'What is a Vizard alternative for Twitch and Kick?', a: 'Clip Network watches Twitch, YouTube and Kick channels, clips each new recording automatically and posts approved clips to short-video platforms.' },
      { q: 'Is there a free alternative with no watermark?', a: `Clip Network’s Free plan includes ${FREE.monthlyClipLimit} clips a month and adds no watermark on any plan.` },
    ],
    related: ['/opus-clip-alternative', '/auto-clipper', '/free-clipping-tool', '/clipping-agency-software'],
    updated: UPDATED,
  },
];

export const GUIDES: Guide[] = [
  {
    slug: 'what-is-stream-clipping',
    title: 'What is stream clipping? A plain guide for streamers and clippers',
    description: 'Stream clipping explained: what it is, why streamers and brands pay for it, how a clip is made, what makes a good one and what permission you need.',
    h1: 'What is stream clipping?',
    answer: 'Stream clipping is cutting the best moments of a long live stream into short vertical videos for TikTok, YouTube Shorts and Instagram Reels. A good clip is usually 15 to 60 seconds long, starts on the moment itself, has captions you can read with the sound off and is posted with the streamer’s permission.',
    published: UPDATED,
    updated: UPDATED,
    blocks: [
      {
        heading: 'Why clipping exists',
        paragraphs: [
          'A live stream can run for hours, but many people discover creators through short videos. Clips carry the best moments to people who would never sit through a full stream, and send some of them back to the channel.',
          'That is why streamers clip their own streams, hire editors to do it, or run clipping programs where independent clippers post clips and are paid for the views they bring.',
        ],
      },
      {
        heading: 'How a clip is made',
        paragraphs: ['Whether by hand or with a tool, the steps are the same:'],
        bullets: [
          'Find the moment: a reaction, a play, a line people will repeat',
          'Cut it tight: start on the action, end before the energy drops',
          'Reframe for a phone: vertical 9:16, with the facecam kept in frame',
          'Add captions timed to the words, and a hook title if it helps',
          'Check it against the creator’s or campaign’s rules',
          'Post it to TikTok, Shorts and Reels with a title that tells the truth',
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
        heading: 'Doing it with a tool',
        paragraphs: [
          `Clip Network does these steps for Twitch, YouTube and Kick streams: it suggests the strongest moments of each recording (or you pick them), frames and captions them, checks them against your brand rules and posts the ones you approve to ${POSTS_TO}.`,
        ],
      },
    ],
    faqs: [
      { q: 'How long should a stream clip be?', a: 'Usually 15 to 60 seconds: long enough for the moment to land, short enough to watch to the end.' },
      { q: 'Is clipping someone else’s stream allowed?', a: 'Only with permission, such as a creator’s clipping program. Without it, clips can be taken down and accounts penalised.' },
      { q: 'What is a clipper?', a: 'Someone who cuts and posts clips of creators’ streams, often paid per view through a clipping program or campaign.' },
    ],
    related: ['/twitch-clip-maker', '/guides/how-to-start-a-clipping-agency', '/guides/clipping-campaign-rules-checklist', '/clipping-campaigns'],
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
        ],
      },
    ],
    faqs: [
      { q: 'What rules should a clipping campaign have?', a: 'Permission and scope, required topics, banned words, truthful titles, a logo rule, sponsorship disclosure, the accounts clips post to and how views are reported.' },
      { q: 'How do you stop off-brand clips from posting?', a: 'Make the rules checkable (lists of topics and words, a clear logo rule) and check every clip before it posts. Clip Network blocks clips that break a rule.' },
    ],
    related: ['/clipping-campaigns', '/clipping-agency-software', '/guides/how-to-start-a-clipping-agency', '/guides/what-is-stream-clipping'],
  },
  {
    slug: 'how-to-clip-kick-streams-for-tiktok',
    title: 'How to clip Kick streams for TikTok, Shorts and Reels',
    description: 'Step by step: find the moment in a Kick stream, reframe it for vertical video, caption it and post it to TikTok, YouTube Shorts and Instagram Reels, by hand or automatically.',
    h1: 'How to clip Kick streams for TikTok',
    answer: 'To clip a Kick stream for TikTok: open the stream recording, find a 15 to 60 second moment, reframe it to vertical 9:16 with the facecam kept in frame, add captions timed to the words, and post it with a truthful title, with the streamer’s permission. Clip Network can do this for every new recording on a Kick channel and post approved clips to TikTok for you.',
    published: UPDATED,
    updated: UPDATED,
    blocks: [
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
          'Add the Kick channel once with its framing, caption style and brand rules. For each new recording Clip Network suggests the strongest moments (or you set the times), makes captioned vertical clips with sound effects, scores them against your rules and posts the ones you approve to the TikTok, YouTube, Instagram, Facebook and X accounts you connected, at once or on a schedule.',
        ],
      },
      {
        heading: 'Before you post',
        paragraphs: [
          'Make sure you have the streamer’s permission (many run clipping programs with their own rules), that the title describes the moment truthfully, and that sponsored clips are disclosed the way each platform requires.',
        ],
      },
    ],
    faqs: [
      { q: 'What size should a TikTok clip be?', a: 'Vertical 9:16, usually 1080 by 1920 pixels.' },
      { q: 'How long should a Kick clip on TikTok be?', a: 'Usually 15 to 60 seconds. Start on the moment itself rather than the build-up.' },
      { q: 'Can Kick clips be posted to TikTok automatically?', a: 'Yes with Clip Network: approved clips post to your connected TikTok account at once or on a schedule, and Autopilot can approve clips that pass your brand rules.' },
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
          `Earnings scale with the number of good clips you post. Clip Network finds the strongest moments in Twitch, YouTube and Kick streams with AI, captions them, checks each one against the campaign’s rules (required topics, banned words, clickbait, logos) before it can post, and posts approved clips to ${POSTS_TO}. Free includes ${FREE.monthlyClipLimit} clips a month with no watermark.`,
        ],
      },
    ],
    faqs: [
      { q: 'How do clippers get paid?', a: 'Usually per thousand verified views through a clipping campaign, or a fee from a creator or agency they clip for.' },
      { q: 'Where do I find clipping campaigns?', a: 'Creators, podcasts and brands list them on creator marketplaces and their own channels; agencies also hire clippers directly.' },
      { q: 'Why was my clip not paid?', a: 'Most often it broke a campaign rule: a missing required mention, a banned word, a clickbait title, an added logo or missing disclosure.' },
      { q: 'Do I need permission to clip a creator?', a: 'Yes. Clip only content you have permission for, such as a creator’s own clipping campaign, and follow its rules.' },
    ],
    related: ['/guides/clipping-campaign-rules-checklist', '/free-clipping-tool', '/guides/what-is-stream-clipping', '/clipping-campaigns'],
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
  const core: Record<string, string> = { '/pricing': 'Pricing', '/product': 'How it works', '/docs': 'Help guide', '/guides': 'Guides' };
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

/** WebPage + HowTo for a landing page: the answer is the page's description, the steps its how-to. */
export function landingJsonLd(page: LandingPage) {
  const url = `${siteUrl()}${page.path}`;
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebPage',
        '@id': url,
        url,
        name: page.title,
        description: page.description,
        dateModified: page.updated,
        isPartOf: { '@id': `${siteUrl()}/#site` },
        about: { '@type': 'SoftwareApplication', name: SITE_NAME, applicationCategory: 'MultimediaApplication', operatingSystem: 'Web' },
      },
      {
        '@type': 'HowTo',
        name: page.h1,
        description: page.answer,
        step: page.steps.map((s, i) => ({ '@type': 'HowToStep', position: i + 1, name: s.name, text: s.text })),
      },
    ],
  };
}

/** Article for a guide. */
export function guideJsonLd(g: Guide) {
  const url = siteUrl();
  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: g.title,
    description: g.description,
    url: `${url}/guides/${g.slug}`,
    mainEntityOfPage: `${url}/guides/${g.slug}`,
    datePublished: g.published,
    dateModified: g.updated,
    image: `${url}/guides/${g.slug}/opengraph-image`,
    author: { '@type': 'Organization', name: SITE_NAME, url },
    publisher: { '@type': 'Organization', name: SITE_NAME, url, logo: { '@type': 'ImageObject', url: `${url}/brand/logo-512.png` } },
  };
}
