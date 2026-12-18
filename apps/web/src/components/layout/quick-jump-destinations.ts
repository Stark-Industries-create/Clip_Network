export type Destination = { label: string; href: string; group: 'Do' | 'Go to' | 'Settings'; words?: string };

/** Everything a person reaches for often, in plain words, with the other words people type for it. */
export const DESTINATIONS: Destination[] = [
  { group: 'Do', label: 'Clip a video', href: '/replays/new', words: 'paste link replay youtube twitch kick new' },
  { group: 'Do', label: 'Review clips waiting for your OK', href: '/approvals', words: 'approve queue review' },
  { group: 'Do', label: 'Post a ready clip', href: '/clips?status=ready', words: 'publish share send' },
  { group: 'Do', label: 'Upload a video', href: '/sources', words: 'file mp4 recording' },
  { group: 'Do', label: 'Add a creator', href: '/creators', words: 'channel follow watch stream' },
  { group: 'Do', label: 'Connect a social account', href: '/social-accounts', words: 'tiktok instagram youtube x facebook' },
  { group: 'Go to', label: 'Home', href: '/dashboard', words: 'dashboard start' },
  { group: 'Go to', label: 'Clips', href: '/clips', words: 'library shorts' },
  { group: 'Go to', label: 'Recordings', href: '/sources', words: 'sources videos streams moments' },
  { group: 'Go to', label: 'Creators', href: '/creators', words: 'channels' },
  { group: 'Go to', label: 'Calendar', href: '/calendar', words: 'schedule publish posts' },
  { group: 'Go to', label: 'Analytics', href: '/analytics', words: 'views stats performance' },
  { group: 'Go to', label: 'Campaigns', href: '/campaigns', words: 'brief brand rules' },
  { group: 'Go to', label: 'Help', href: '/support', words: 'support contact docs' },
  { group: 'Settings', label: 'Workspace', href: '/settings/workspace', words: 'autopilot name' },
  { group: 'Settings', label: 'Editing styles', href: '/settings/styles', words: 'captions look font' },
  { group: 'Settings', label: 'Team', href: '/settings/team', words: 'members invite roles' },
  { group: 'Settings', label: 'Plan & billing', href: '/settings/billing', words: 'upgrade price subscription' },
  { group: 'Settings', label: 'Usage', href: '/settings/usage', words: 'hours clips left limit' },
  { group: 'Settings', label: 'Profile', href: '/settings/profile', words: 'password email account' },
  { group: 'Settings', label: 'Notifications', href: '/settings/notifications', words: 'email alerts' },
  { group: 'Settings', label: 'Clip choice', href: '/settings/clips', words: 'length moments rules' },
];

/** Destinations whose label or extra words contain every typed word; labels that start with the text come first. */
export function matchDestinations(query: string, list: Destination[] = DESTINATIONS): Destination[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  const q = query.trim().toLowerCase();
  return list
    .filter((d) => {
      const hay = `${d.label} ${d.words ?? ''}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => Number(b.label.toLowerCase().startsWith(q)) - Number(a.label.toLowerCase().startsWith(q)));
}
