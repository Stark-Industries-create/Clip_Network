const SPECIAL: Record<string, string> = {
  DRAFT: 'Changes requested',
  OPERATOR: 'Reviewer',
  CENTER_CROP_9_16: 'Center crop 9:16',
  SPLIT_FACECAM_BOTTOM: 'Split, facecam bottom',
  PIP_FACECAM: 'Facecam in a corner box',
  TWO_SPEAKER_SPLIT: 'Two speakers, one above the other',
  PUBLISHED_LIVE: 'Published',
  PUBLISHED_SANDBOX: 'Published (test)',
  SANDBOX_SIMULATED: 'Test account',
  SANDBOX: 'Test account',
  LIVE_OAUTH: 'Live',
  TIKTOK: 'TikTok',
  YOUTUBE: 'YouTube',
  YOUTUBE_SHORTS: 'YouTube Shorts',
  INSTAGRAM: 'Instagram',
  INSTAGRAM_REELS: 'Instagram Reels',
  FACEBOOK: 'Facebook',
  FACEBOOK_REELS: 'Facebook Reels',
  TWITCH: 'Twitch',
  KICK: 'Kick',
  X: 'X',
};

/** Turn an internal enum value such as AWAITING_APPROVAL into reader text ("Awaiting approval"). */
export function humanize(value: string | null | undefined): string {
  if (!value) return '';
  if (SPECIAL[value]) return SPECIAL[value];
  if (!/^[A-Z0-9_]+$/.test(value)) return value;
  const text = value.toLowerCase().replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
