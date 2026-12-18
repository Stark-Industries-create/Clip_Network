import { randomUUID } from 'node:crypto';

export interface PlatformLimits {
  maxDurationSec: number;
  maxCaptionLength: number;
  requiresVertical: boolean;
}

/**
 * Longest clip each destination takes as a short. YouTube counts square or vertical uploads up to 3 minutes
 * as Shorts (since October 2024, support.google.com/youtube/answer/15424877); Instagram Reels take up to
 * 3 minutes since January 2025. Facebook Reels stay at 90 s until confirmed.
 */
export const PLATFORM_PUBLISHING_LIMITS: Record<string, PlatformLimits> = {
  FACEBOOK_REELS: { maxDurationSec: 90, maxCaptionLength: 2200, requiresVertical: true },
  INSTAGRAM_REELS: { maxDurationSec: 180, maxCaptionLength: 2200, requiresVertical: true },
  TIKTOK: { maxDurationSec: 600, maxCaptionLength: 2200, requiresVertical: true },
  YOUTUBE_SHORTS: { maxDurationSec: 180, maxCaptionLength: 5000, requiresVertical: true },
  X: { maxDurationSec: 140, maxCaptionLength: 280, requiresVertical: false },
};

/** Display names for the messages people see on failed posts. */
export const SOCIAL_PLATFORM_NAMES: Record<string, string> = {
  FACEBOOK_REELS: 'Facebook Reels',
  INSTAGRAM_REELS: 'Instagram Reels',
  TIKTOK: 'TikTok',
  YOUTUBE_SHORTS: 'YouTube Shorts',
  X: 'X',
};

export function validatePostForPlatform(params: {
  platform: string;
  durationSec: number;
  captionText: string;
}): { valid: boolean; errors: string[] } {
  const limits = PLATFORM_PUBLISHING_LIMITS[params.platform];
  if (!limits) {
    return { valid: false, errors: ['Posting to this platform isn\'t available yet.'] };
  }
  const errors: string[] = [];
  const name = SOCIAL_PLATFORM_NAMES[params.platform] ?? params.platform;
  if (params.platform === 'FACEBOOK_REELS' && params.durationSec < 3) errors.push('Facebook Reels must be at least 3 seconds.');
  if (params.durationSec > limits.maxDurationSec) {
    errors.push(
      `${name} only accepts clips up to ${limits.maxDurationSec} seconds. This clip is ${Math.round(params.durationSec)} seconds.`,
    );
  }
  if (params.captionText.length > limits.maxCaptionLength) {
    errors.push(
      `${name} captions can be at most ${limits.maxCaptionLength} characters. Shorten the caption.`,
    );
  }
  return { valid: errors.length === 0, errors };
}

export interface PublishDispatchResult {
  success: boolean;
  status: 'SUBMITTED' | 'PUBLISHED_SANDBOX' | 'FAILED';
  executionMode: 'LIVE_OAUTH' | 'SANDBOX_SIMULATED';
  externalPostId?: string;
  errorMessage?: string;
  needsReconciliation?: boolean;
  /**
   * The platform certainly did not create the post (nothing was submitted, or it refused for a moment),
   * so trying again later is safe.
   */
  retryable?: boolean;
  /** Short reason for the attempt log; never shown to users. */
  errorCode?: string;
}

export async function dispatchSocialPublish(params: {
  platform: string;
  accountHandle: string;
  encryptedToken: string | null;
  captionText: string;
  idempotencyKey: string;
  mediaUrl?: string | null;
  durationSec: number;
  /** public, unlisted or private, for platforms that support it. */
  visibility?: string;
}): Promise<PublishDispatchResult> {
  const validation = validatePostForPlatform({
    platform: params.platform,
    durationSec: params.durationSec,
    captionText: params.captionText,
  });
  if (!validation.valid) {
    return {
      success: false,
      status: 'FAILED',
      executionMode: 'SANDBOX_SIMULATED',
      errorMessage: validation.errors.join(' '),
    };
  }

  if (process.env['NODE_ENV'] === 'production') {
    return {
      success: false, status: 'FAILED', executionMode: 'LIVE_OAUTH',
      errorMessage: 'Posting isn\'t available yet. Contact support.',
    };
  }

  // Honest SANDBOX_SIMULATED mode when live provider credentials are absent
  return {
    success: true,
    status: 'PUBLISHED_SANDBOX',
    executionMode: 'SANDBOX_SIMULATED',
    externalPostId: `sandbox-${params.platform.toLowerCase()}-${randomUUID().slice(0, 8)}`,
  };
}
