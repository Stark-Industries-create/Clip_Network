/**
 * A platform refused a post before it could exist there, so trying again can never post it twice. Every other
 * error during a post counts as unconfirmed: the platform may have taken it.
 */
export class NotPostedError extends Error {
  constructor(
    readonly code: string,
    /** Why, in words for the account's owner. */
    message: string,
    readonly options: {
      /** Passing: worth another automatic try, after the usual wait or at `retryAt`. */
      temporary?: boolean;
      retryAt?: Date;
      /** The sign-in itself was refused; the account needs connecting again. */
      reconnect?: boolean;
    } = {},
  ) {
    super(message);
    this.name = 'NotPostedError';
  }
}

/** YouTube's daily API allowance resets at midnight Pacific time: 07:00 or 08:00 UTC. */
function nextYouTubeQuotaReset(now: Date) {
  const at = new Date(now);
  at.setUTCHours(8, 5, 0, 0);
  if (at <= now) at.setUTCDate(at.getUTCDate() + 1);
  return at;
}

/** What a refusal from YouTube means. Call it only while no video can have been created. */
export async function youTubeRefusal(response: Response, now = new Date()): Promise<NotPostedError> {
  const body = await response.json().catch(() => null) as { error?: { errors?: { reason?: string }[]; status?: string } } | null;
  const reason = String(body?.error?.errors?.[0]?.reason ?? body?.error?.status ?? '').replace(/[^A-Za-z_]/g, '').slice(0, 60);
  const { status } = response;
  if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') {
    return new NotPostedError('YOUTUBE_QUOTA', 'Clip Network reached its daily YouTube upload allowance.', { temporary: true, retryAt: nextYouTubeQuotaReset(now) });
  }
  if (reason === 'uploadLimitExceeded') {
    return new NotPostedError('YOUTUBE_CHANNEL_LIMIT', 'This YouTube channel reached its upload limit for now.', { temporary: true, retryAt: new Date(now.getTime() + 24 * 60 * 60_000) });
  }
  if (status === 429 || status >= 500 || reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded') {
    return new NotPostedError('YOUTUBE_BUSY', 'YouTube could not take the upload right now.', { temporary: true });
  }
  if (reason === 'youtubeSignupRequired') {
    return new NotPostedError('YOUTUBE_NO_CHANNEL', 'This Google account has no YouTube channel. Create one on YouTube, then connect it again.');
  }
  if (status === 401 || reason === 'insufficientPermissions') {
    return new NotPostedError('YOUTUBE_SIGN_IN', 'YouTube no longer accepts this sign-in. Reconnect the account, allow uploads and retry.', { reconnect: true });
  }
  if (reason === 'invalidTitle' || reason === 'invalidDescription') {
    return new NotPostedError('YOUTUBE_WORDS', 'YouTube did not accept the title or description. Change the caption (it cannot contain < or >) and retry.');
  }
  return new NotPostedError('YOUTUBE_REFUSED', `YouTube refused the upload (${reason || `HTTP ${status}`}).`);
}
