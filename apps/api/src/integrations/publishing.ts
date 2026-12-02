import { randomUUID } from 'node:crypto';
import { decryptSecret } from '@clip-network/shared/crypto';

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
  YOUTUBE_SHORTS: { maxDurationSec: 180, maxCaptionLength: 500, requiresVertical: true },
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

function postizSettings(platform: string, caption: string, visibility = 'public') {
  switch (platform) {
    case 'INSTAGRAM_REELS':
      return { __type: 'instagram', post_type: 'post' };
    case 'X':
      return { __type: 'x', who_can_reply_post: 'everyone' };
    case 'YOUTUBE_SHORTS': {
      const audience = process.env['POSTIZ_YOUTUBE_MADE_FOR_KIDS'];
      if (audience !== 'yes' && audience !== 'no') return null;
      return {
        __type: 'youtube', title: caption.trim().slice(0, 100).padEnd(2, '.'), type: ['public', 'unlisted', 'private'].includes(visibility) ? visibility : 'public',
        selfDeclaredMadeForKids: audience, tags: [],
      };
    }
    default:
      return null;
  }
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

  const postizKey = process.env['POSTIZ_API_KEY']?.trim();
  const postizBase =
    process.env['POSTIZ_API_BASE_URL']?.trim() || 'https://api.postiz.com/public/v1';

  if (postizKey && postizKey.length > 8 && params.encryptedToken) {
    try {
      const credential = decryptSecret(params.encryptedToken);
      const standalone = params.platform === 'INSTAGRAM_REELS' && credential.startsWith('instagram-standalone:');
      const settings = standalone ? { __type: 'instagram-standalone', post_type: 'post' } : postizSettings(params.platform, params.captionText, params.visibility);
      if (!settings) {
        return {
          success: false, status: 'FAILED', executionMode: 'LIVE_OAUTH',
          errorMessage: 'This destination needs platform-specific publishing settings before it can post.',
        };
      }
      const decryptedIntegrationId = standalone ? credential.slice('instagram-standalone:'.length) : credential;
      if (!params.mediaUrl) {
        return { success: false, status: 'FAILED', executionMode: 'LIVE_OAUTH', errorMessage: 'This clip has no finished video yet.' };
      }
      const assetResponse = await fetch(`${postizBase}/upload-from-url`, {
        method: 'POST',
        headers: { Authorization: postizKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: params.mediaUrl }),
        redirect: 'error', signal: AbortSignal.timeout(30_000),
      });
      const asset = assetResponse.ok ? await assetResponse.json().catch(() => null) as { id?: string; path?: string } | null : null;
      if (!asset?.id || !asset.path) {
        // No post was created yet: the media upload is the first step.
        return {
          success: false, status: 'FAILED', executionMode: 'LIVE_OAUTH', errorMessage: 'The platform could not accept the video.',
          retryable: true, errorCode: 'MEDIA_UPLOAD_FAILED',
        };
      }
      const res = await fetch(`${postizBase}/posts`, {
        method: 'POST',
        redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: {
          Authorization: postizKey,
          'Content-Type': 'application/json',
          'Idempotency-Key': params.idempotencyKey,
        },
        body: JSON.stringify({
          type: 'now', date: new Date().toISOString(), shortLink: false, tags: [],
          posts: [
            {
              integration: { id: decryptedIntegrationId },
              settings,
              value: [
                {
                  content: params.captionText,
                  image: [{ id: asset.id, path: asset.path }],
                },
              ],
            },
          ],
        }),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => `HTTP ${res.status}`);
        console.warn('Postiz publish rejected', res.status, errText.slice(0, 500));
        return {
          success: false,
          status: 'FAILED',
          executionMode: 'LIVE_OAUTH',
          errorMessage: res.status === 429
            ? 'The platform asked us to slow down. We\'ll try again shortly.'
            : 'The platform rejected this post. Check the connected account and retry.',
          needsReconciliation: res.status >= 500,
          // A rate limit is a refusal: nothing was posted.
          retryable: res.status === 429,
          errorCode: `HTTP_${res.status}`,
        };
      }

      const body = (await res.json().catch(() => null)) as { id?: string; postId?: string } | { postId?: string }[] | null;
      const externalPostId = Array.isArray(body) ? body[0]?.postId : body?.postId ?? body?.id;
      if (!externalPostId) {
        return {
          success: false, status: 'FAILED', executionMode: 'LIVE_OAUTH', needsReconciliation: true,
          errorMessage: 'We could not confirm this post went out. Check the platform before retrying.',
        };
      }
      return {
        success: true,
        status: 'SUBMITTED',
        executionMode: 'LIVE_OAUTH',
        externalPostId,
      };
    } catch (err) {
      console.warn('Postiz publish request failed', err instanceof Error ? err.message : String(err));
      return {
        success: false,
        status: 'FAILED',
        executionMode: 'LIVE_OAUTH',
        errorMessage: 'Could not reach the platform. We\'ll try again.',
        needsReconciliation: true,
      };
    }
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

export interface PostizPostState {
  id: string;
  state: string;
  publishDate?: string;
  releaseURL?: string;
}

export async function listPostizPostStates(startDate: Date): Promise<PostizPostState[]> {
  const key = process.env['POSTIZ_API_KEY']?.trim();
  if (!key) return [];
  const base = process.env['POSTIZ_API_BASE_URL']?.trim() || 'https://api.postiz.com/public/v1';
  const url = new URL(`${base}/posts`);
  url.searchParams.set('startDate', startDate.toISOString());
  url.searchParams.set('endDate', new Date(Date.now() + 60_000).toISOString());
  const response = await fetch(url, {
    headers: { Authorization: key }, redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Postiz status lookup failed (${response.status})`);
  const body = await response.json() as { posts?: PostizPostState[] };
  if (!Array.isArray(body.posts)) throw new Error('Postiz status response contained no post list');
  return body.posts;
}
