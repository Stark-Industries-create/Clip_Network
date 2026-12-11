/**
 * "What's new" in the notification bell (components/NotificationBell.tsx). Shipped, user-visible changes only,
 * newest first, each dated by the commit that shipped it. Add new entries at the top.
 */
export interface ChangelogEntry {
  /** YYYY-MM-DD, the day the change shipped. */
  date: string;
  title: string;
  /** One sentence. */
  body: string;
  href?: string;
}

export const CHANGELOG: readonly ChangelogEntry[] = [
  {
    date: '2026-12-10',
    title: 'Clipping pay calculator',
    body: 'Work out what one clip and a month of clips earn from views, the rate and the campaign limits, with no sign-up.',
    href: '/clipping-pay-calculator',
  },
  {
    date: '2026-12-08',
    title: 'Approve all clips at once',
    body: 'Approve every clip waiting in Review in one go, and clip the first part of a recording longer than your plan allows.',
    href: '/approvals',
  },
  {
    date: '2026-12-08',
    title: 'Posting pace',
    body: 'Set the most clips that go out to each platform in one day.',
    href: '/settings/workspace',
  },
  {
    date: '2026-12-07',
    title: 'Moments first',
    body: 'With Autopilot off, a video\'s best moments are found first, and only the ones you pick become clips and count toward your plan.',
  },
  {
    date: '2026-12-07',
    title: 'Skip or clear queued recordings',
    body: 'Take one waiting recording out of the queue, or clear all of a creator\'s queued recordings.',
    href: '/creators',
  },
  {
    date: '2026-12-07',
    title: 'Instagram cover from your clip',
    body: 'Reels now use the clip\'s still frame as their cover, and clips are encoded the way Instagram, TikTok and Shorts expect.',
  },
];

/** localStorage key holding the date of the newest entry this browser has seen. */
export const CHANGELOG_SEEN_KEY = 'clipnetwork:whats-new-seen';

/** Entries newer than the date last seen; every entry when nothing was seen yet. */
export function unseenEntries(seen: string | null, entries: readonly ChangelogEntry[] = CHANGELOG) {
  return seen ? entries.filter((entry) => entry.date > seen) : [...entries];
}
