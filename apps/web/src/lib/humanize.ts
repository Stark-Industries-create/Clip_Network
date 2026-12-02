const SPECIAL: Record<string, string> = {
  DRAFT: 'Changes requested',
  OPERATOR: 'Reviewer',
  // Layouts: the same names as the editor's Crop tab and the creator settings.
  CENTER_CROP_9_16: 'Follow the speaker',
  SPLIT_FACECAM_BOTTOM: 'Gameplay with the facecam below',
  PIP_FACECAM: 'Facecam above the scene',
  TWO_SPEAKER_SPLIT: 'Two speakers stacked',
  // Clip and version progress, in the words people use.
  PENDING: 'Waiting',
  QUEUED: 'Waiting',
  RUNNING: 'Making',
  COMPLETED: 'Ready',
  TIMED_OUT: 'Took too long',
  AWAITING_APPROVAL: 'Waiting for approval',
  NEEDS_REVIEW: 'Flagged for review',
  DISQUALIFIED: 'Failed brand check',
  PUBLISHED_LIVE: 'Published',
  PUBLISHED_SANDBOX: 'Practice post (not really published)',
  SANDBOX_SIMULATED: 'Practice account',
  SANDBOX: 'Practice account',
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
