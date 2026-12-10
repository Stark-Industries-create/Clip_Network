const SPECIAL: Record<string, string> = {
  DRAFT: 'Changes requested',
  MOMENTS_READY: 'Moments ready',
  OPERATOR: 'Reviewer',
  // Layouts: the same names as the editor's Crop tab and the creator settings.
  CENTER_CROP_9_16: 'Follow the speaker',
  SPLIT_FACECAM_BOTTOM: 'Gameplay with the facecam below',
  PIP_FACECAM: 'Facecam above the scene',
  TWO_SPEAKER_SPLIT: 'Two speakers stacked',
  // Clip and version progress, in the words people use.
  PENDING: 'Waiting',
  QUEUED: 'Waiting to start',
  RUNNING: 'Being made',
  RENDERING: 'Being made',
  PROCESSING: 'Working on it',
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Ready',
  SUCCEEDED: 'Done',
  ERROR: 'Something went wrong',
  TIMED_OUT: 'Took too long',
  HELD_BY_PLAN: 'Paused by your plan limit',
  // Recordings, in the same words as the Livestreams page.
  DETECTED: 'Waiting',
  FINALIZING: 'Just ended',
  CLIPPED: 'Clips ready',
  SKIPPED: 'Not clipped',
  WAITING_FOR_STREAM: 'Waiting for the stream',
  CLIPPING_LIVE: 'Clipping live',
  FINDING_MOMENTS: 'Finding moments',
  CAPTIONS: "The video's own captions",
  WHISPER: 'Our own transcription',
  // Posts and accounts.
  PUBLISHING: 'Posting now',
  NEEDS_RECONNECT: 'Sign in again',
  DISCONNECTED: 'Not connected',
  REVOKED: 'Turned off',
  PAST_DUE: 'Payment overdue',
  TRIALING: 'Free trial',
  SUPER_ADMIN: 'Clip Network staff',
  CHANGES_REQUESTED: 'Changes requested',
  COMPLIANCE_FAILED: 'Failed brand check',
  AWAITING_APPROVAL: 'Waiting for approval',
  NEEDS_REVIEW: 'Flagged for review',
  DISQUALIFIED: 'Failed brand check',
  PUBLISHED_LIVE: 'Published',
  PUBLISHED_SANDBOX: 'Practice post (not really published)',
  SANDBOX_SIMULATED: 'Practice account',
  SANDBOX: 'Practice account',
  LIVE_OAUTH: 'Live',
  LIVE_PLATFORM_METRICS: 'Live platform data',
  MIXED_TELEMETRY: 'Live data, test posts left out',
  SANDBOX_SIMULATED_TELEMETRY: 'No platform data yet',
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

/**
 * Server or system messages that would read as developer language to a streamer: status codes, stack
 * traces, exception names, raw field types, system words. Plain sentences such as "This month's clips are
 * used up." do not match and are shown as they are.
 */
const TECHNICAL = /internal (server )?error|\bunauthori[sz]ed\b|\bforbidden\b|\bbad request\b|\b(type|reference|syntax|range)error\b|\bexception\b|\bstack\b|status code|\bhttp\s*\d{3}\b|^\d{3}\b|\b(prisma|sql|postgres|redis|ffmpeg|ffprobe|stderr|stdout|spawn|errno)\b|exit(ed)? (with )?code|\b(null|undefined|nan)\b|\bjson\b|unexpected token|failed to fetch|load failed|\bnetworkerror\b|\baborted?\b|(fetch|request) failed|\bnetwork error\b|\b(jwt|oauth|webhook|payload|endpoint|worker|cron|uuid)\b|\bs3\b|\bbucket\b|expected \w+, received \w+|\bat \S+:\d+|[{}<>[\]]/i;
/** System error codes such as ECONNREFUSED or ETIMEDOUT (case matters, so "Enter" does not match). */
const ERROR_CODE = /\bE[A-Z]{4,}\b/;

/** True when a message reads as developer language (see TECHNICAL). */
export function looksTechnical(message: string): boolean {
  return TECHNICAL.test(message) || ERROR_CODE.test(message);
}

/** A server message when it is already a plain sentence, otherwise the plain fallback. */
export function friendlyError(message: unknown, fallback: string): string {
  return typeof message === 'string' && message.trim() && !looksTechnical(message) ? message : fallback;
}
