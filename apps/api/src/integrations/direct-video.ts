import { bearer, form, isTikTokDirectPostEnabled, META_VERSION, providerRequest, type DirectCredential } from './direct-social.js';
import { NotPostedError, youTubeRefusal } from './not-posted.js';

const ig = `https://graph.instagram.com/${META_VERSION}`;
const fb = `https://graph.facebook.com/${META_VERSION}`;
const tt = 'https://open.tiktokapis.com/v2/post/publish';
const yt = 'https://www.googleapis.com/youtube/v3';
const xApi = 'https://api.x.com/2';
const X_CHUNK = 4 * 1024 * 1024;
/** Whole-transfer budget for a YouTube upload; must stay below PUBLISHING_STALE_MS (publish-clip.ts). */
const YOUTUBE_TRANSFER_MS = 15 * 60_000;

/** Uploads the clip to X in chunks, waits for processing, then posts it. Returns the post ID. */
async function publishToX(accessToken: string, mediaUrl: string, caption: string): Promise<string> {
  const source = await fetch(mediaUrl, { redirect: 'error', signal: AbortSignal.timeout(120_000) });
  if (!source.ok) throw new Error('Video storage response is invalid');
  const video = Buffer.from(await source.arrayBuffer());
  if (!video.length || video.length > 512 * 1024 * 1024) throw new Error('Video size is not supported by X');
  const init = await providerRequest<{ data: { id: string } }>(`${xApi}/media/upload/initialize`, json(accessToken, {
    media_type: 'video/mp4', total_bytes: video.length, media_category: 'amplify_video',
  }));
  const mediaId = requiredId(init.data?.id);
  for (let index = 0, offset = 0; offset < video.length; index++, offset += X_CHUNK) {
    const body = new FormData();
    body.set('segment_index', String(index));
    body.set('media', new Blob([video.subarray(offset, offset + X_CHUNK)], { type: 'application/octet-stream' }), 'clip.mp4');
    const appended = await fetch(`${xApi}/media/upload/${mediaId}/append`, {
      method: 'POST', headers: bearer(accessToken), body, redirect: 'error', signal: AbortSignal.timeout(120_000),
    });
    if (!appended.ok) throw new Error(`X media upload failed (HTTP ${appended.status})`);
  }
  type Processing = { data?: { processing_info?: { state?: string; check_after_secs?: number } } };
  let state = (await providerRequest<Processing>(`${xApi}/media/upload/${mediaId}/finalize`, { method: 'POST', headers: bearer(accessToken) })).data?.processing_info;
  for (let waited = 0; state && state.state !== 'succeeded'; ) {
    if (state.state === 'failed' || waited > 300) throw new Error('X could not process the video');
    const delay = Math.min(30, Math.max(1, state.check_after_secs ?? 5));
    await new Promise((resolve) => setTimeout(resolve, delay * 1000));
    waited += delay;
    state = (await providerRequest<Processing>(`${xApi}/media/upload?command=STATUS&media_id=${mediaId}`, { headers: bearer(accessToken) })).data?.processing_info;
  }
  const text = caption.length > 280 ? `${caption.slice(0, 279).trimEnd()}…` : caption;
  const post = await providerRequest<{ data: { id: string } }>(`${xApi}/tweets`, json(accessToken, { text, media: { media_ids: [mediaId] } }));
  return requiredId(post.data?.id);
}

/**
 * TikTok Direct Post (`video.publish`, audited apps only). TikTok requires asking which audiences the
 * creator allows right before posting; the account's visibility picks one of them, and the post is
 * refused (never posted more widely) when that audience is not offered.
 */
const TIKTOK_PRIVACY: Record<Visibility, string[]> = {
  public: ['PUBLIC_TO_EVERYONE'],
  unlisted: ['MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'],
  private: ['SELF_ONLY'],
};

async function publishToTikTok(accessToken: string, mediaUrl: string, caption: string, visibility: Visibility): Promise<string> {
  const info = await providerRequest<{ data?: { privacy_level_options?: string[] } }>(`${tt}/creator_info/query/`, json(accessToken, {}));
  const offered = info.data?.privacy_level_options ?? [];
  const privacy = TIKTOK_PRIVACY[visibility].find((level) => offered.includes(level));
  if (!privacy) throw new Error('TikTok does not offer this account audience for new posts');
  const result = await providerRequest<{ data: { publish_id: string } }>(`${tt}/video/init/`, json(accessToken, {
    post_info: { title: caption.slice(0, 2200), privacy_level: privacy, disable_comment: false, disable_duet: false, disable_stitch: false },
    source_info: { source: 'PULL_FROM_URL', video_url: mediaUrl },
  }));
  return requiredId(result.data.publish_id);
}

function json(token: string, body: unknown) {
  return { method: 'POST', headers: { ...bearer(token), 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function safeUploadEndpoint(raw: string, host: string) {
  const url = new URL(raw);
  if (url.origin !== `https://${host}` || url.username || url.password) throw new Error('Unexpected provider upload endpoint');
  return url.href;
}

function requiredId(id: unknown): string {
  if (typeof id === 'string' && /^[\w.~:-]{1,200}$/.test(id)) return id;
  throw new Error('Provider returned no usable media identifier');
}

export type Visibility = 'public' | 'unlisted' | 'private';
export const VISIBILITIES: readonly Visibility[] = ['public', 'unlisted', 'private'];

export async function submitDirectVideo(
  credential: DirectCredential, mediaUrl: string, caption: string, visibility: Visibility = 'public',
  /**
   * publishAt (YouTube and Facebook): upload now and let the platform publish it at this time.
   * coverUrl (Instagram): a JPEG the Reel uses as its cover, fetched by Instagram while it processes the video.
   * trialReel (Instagram): post a trial reel, shown to non-followers first, with how it graduates to followers.
   */
  options: { publishAt?: Date; coverUrl?: string; trialReel?: TrialReelGraduation } = {},
): Promise<string> {
  const { provider, id, accessToken } = credential;
  switch (provider) {
    case 'instagram': {
      const media = await providerRequest<{ id: string }>(`${ig}/${id}/media`, form({
        media_type: 'REELS', video_url: mediaUrl, caption, share_to_feed: 'true',
        ...(options.coverUrl ? { cover_url: options.coverUrl } : {}),
        ...(options.trialReel ? { trial_params: JSON.stringify({ graduation_strategy: options.trialReel }) } : {}),
      }, accessToken));
      return requiredId(media.id);
    }
    case 'facebook': {
      const started = await providerRequest<{ video_id: string; upload_url: string }>(`${fb}/${id}/video_reels`,
        form({ upload_phase: 'start' }, accessToken));
      const videoId = requiredId(started.video_id);
      const uploadUrl = safeUploadEndpoint(started.upload_url, 'rupload.facebook.com');
      const uploaded = await providerRequest<{ success?: boolean }>(uploadUrl, {
        method: 'POST', headers: { Authorization: `OAuth ${accessToken}`, file_url: mediaUrl },
      });
      if (!uploaded.success) throw new Error('Facebook rejected the upload');
      // With a time, Facebook keeps the Reel unpublished and publishes it itself at that time.
      const finished = await providerRequest<{ success?: boolean }>(`${fb}/${id}/video_reels`, form({
        upload_phase: 'finish', video_id: videoId, description: caption,
        ...(options.publishAt
          ? { video_state: 'SCHEDULED', scheduled_publish_time: String(Math.floor(options.publishAt.getTime() / 1000)) }
          : { video_state: 'PUBLISHED' }),
      }, accessToken));
      if (!finished.success) throw new Error('Facebook did not accept the Reel');
      return videoId;
    }
    case 'youtube': {
      // The source body streams straight into the YouTube upload, so both requests live for the whole
      // transfer: up to 250 MB on a slow link.
      // YouTube makes a video only from uploaded bytes, so until the PUT below every failure is certainly not posted.
      const unread = (temporary: boolean) => new NotPostedError('CLIP_FILE', 'The clip\'s video file could not be read for the upload.', { temporary });
      const source = await fetch(mediaUrl, { redirect: 'error', signal: AbortSignal.timeout(YOUTUBE_TRANSFER_MS) })
        .catch(() => { throw unread(true); });
      const length = Number(source.headers.get('content-length'));
      if (!source.ok || !source.body || !Number.isSafeInteger(length) || length <= 0 || length > 250 * 1024 * 1024) {
        await source.body?.cancel();
        throw unread(!source.ok);
      }
      const started = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?part=snippet,status&uploadType=resumable', {
        ...json(accessToken, { snippet: youtubeSnippet(caption),
          status: youtubeStatus(options.publishAt ? 'private' : visibility, options.publishAt ?? null) }),
        headers: { ...bearer(accessToken), 'Content-Type': 'application/json', 'X-Upload-Content-Type': 'video/mp4', 'X-Upload-Content-Length': String(length) },
        redirect: 'error', signal: AbortSignal.timeout(30_000),
      }).catch(async () => {
        await source.body?.cancel();
        throw new NotPostedError('YOUTUBE_BUSY', 'YouTube could not be reached.', { temporary: true });
      });
      const location = started.headers.get('location');
      if (!started.ok || !location) {
        await source.body.cancel();
        throw await youTubeRefusal(started);
      }
      const upload = await fetch(safeUploadEndpoint(location, 'www.googleapis.com'), {
        method: 'PUT', body: source.body, duplex: 'half',
        headers: { ...bearer(accessToken), 'Content-Type': 'video/mp4', 'Content-Length': String(length) },
        redirect: 'error', signal: AbortSignal.timeout(YOUTUBE_TRANSFER_MS),
      } as RequestInit);
      // A refused upload (4xx) made no video. After a server error YouTube may still have it, so that stays unconfirmed.
      if (upload.status >= 400 && upload.status < 500) throw await youTubeRefusal(upload);
      if (!upload.ok) throw new Error(`YouTube upload failed (HTTP ${upload.status})`);
      return requiredId((await upload.json() as { id: string }).id);
    }
    case 'tiktok': {
      if (isTikTokDirectPostEnabled()) return publishToTikTok(accessToken, mediaUrl, caption, visibility);
      const result = await providerRequest<{ data: { publish_id: string } }>(`${tt}/inbox/video/init/`, json(accessToken, {
        source_info: { source: 'PULL_FROM_URL', video_url: mediaUrl },
      }));
      return requiredId(result.data.publish_id);
    }
    case 'x':
      return publishToX(accessToken, mediaUrl, caption);
  }
}

/**
 * How an Instagram trial reel reaches followers (Content Publishing API `trial_params.graduation_strategy`):
 * SS_PERFORMANCE, automatically when it performs well with non-followers; MANUAL, when the person shares it in the app.
 */
export const TRIAL_REEL_GRADUATIONS = ['SS_PERFORMANCE', 'MANUAL'] as const;
export type TrialReelGraduation = (typeof TRIAL_REEL_GRADUATIONS)[number];
export const isTrialReelGraduation = (value: unknown): value is TrialReelGraduation =>
  typeof value === 'string' && (TRIAL_REEL_GRADUATIONS as readonly string[]).includes(value);

type DirectStatus = 'pending' | 'finish-instagram' | 'published' | 'inbox' | 'failed';
export async function getDirectVideoStatus(credential: DirectCredential, remoteId: string): Promise<DirectStatus> {
  const id = requiredId(remoteId);
  const headers = bearer(credential.accessToken);
  switch (credential.provider) {
    case 'instagram': {
      const data = await providerRequest<{ status_code: string }>(`${ig}/${id}?fields=status_code`, { headers });
      if (data.status_code === 'FINISHED') return 'finish-instagram';
      if (data.status_code === 'PUBLISHED') return 'published';
      return ['ERROR', 'EXPIRED'].includes(data.status_code) ? 'failed' : 'pending';
    }
    case 'facebook': {
      const data = await providerRequest<{ status?: { video_status?: string; publishing_phase?: { status?: string; publish_status?: string } } }>(`${fb}/${id}?fields=status`, { headers });
      const publishing = data.status?.publishing_phase;
      if (publishing?.publish_status === 'published') return 'published';
      return data.status?.video_status === 'error' || publishing?.status === 'error' ? 'failed' : 'pending';
    }
    case 'youtube': {
      const data = await providerRequest<{ items?: { status?: { uploadStatus?: string; privacyStatus?: string; publishAt?: string } }[] }>(
        `${yt}/videos?part=status&id=${id}`, { headers });
      const status = data.items?.[0]?.status;
      if (!status) return 'pending';
      if (status.uploadStatus && ['deleted', 'failed', 'rejected'].includes(status.uploadStatus)) return 'failed';
      // A video YouTube will publish later is processed long before it goes live: it is out only once it
      // is no longer private waiting for its time.
      if (status.publishAt && status.privacyStatus === 'private') return 'pending';
      return status.uploadStatus === 'processed' ? 'published' : 'pending';
    }
    case 'tiktok': {
      const data = await providerRequest<{ data: { status: string } }>(`${tt}/status/fetch/`, json(credential.accessToken, { publish_id: id }));
      if (data.data.status === 'PUBLISH_COMPLETE') return 'published';
      if (data.data.status === 'SEND_TO_USER_INBOX') return 'inbox';
      return data.data.status === 'FAILED' ? 'failed' : 'pending';
    }
    case 'x':
      // The post is created only after X finishes processing the video.
      return 'published';
  }
}

export async function finishInstagramVideo(credential: DirectCredential, containerId: string) {
  const data = await providerRequest<{ id: string }>(`${ig}/${credential.id}/media_publish`, form({
    creation_id: requiredId(containerId),
  }, credential.accessToken));
  return requiredId(data.id);
}

/**
 * The caption as a YouTube title and description: the first line is the title (YouTube takes at most 100
 * characters), the lines after it the description. A one-line caption is both, as before.
 * YouTube refuses the whole upload over a "<" or ">": speaker marks (">>") go, single ones become look-alikes.
 */
export function youtubeSnippet(caption: string): { title: string; description: string } {
  const text = caption.replace(/[ \t]*>>+[ \t]*/g, ' ').replace(/</g, '‹').replace(/>/g, '›').trim();
  const end = text.indexOf('\n');
  const firstLine = (end === -1 ? text : text.slice(0, end)).trim();
  const rest = end === -1 ? '' : text.slice(end + 1).trim();
  return { title: firstLine.slice(0, 100).trim() || 'Clip Network short', description: (rest || text).slice(0, 5000) };
}

/** The status YouTube needs on every upload or change: audience, privacy and (optionally) a publish time. */
function youtubeStatus(privacyStatus: Visibility, publishAt: Date | null) {
  return {
    privacyStatus, selfDeclaredMadeForKids: process.env['YOUTUBE_MADE_FOR_KIDS'] === 'yes',
    ...(publishAt ? { publishAt: publishAt.toISOString() } : {}),
  };
}

/**
 * Moves the time YouTube publishes an uploaded video at, or (null) takes the time off so it stays private
 * and never goes live. Every status field is sent: YouTube resets fields left out of an update.
 */
export async function updateYouTubeSchedule(credential: DirectCredential, videoId: string, publishAt: Date | null) {
  await providerRequest(`${yt}/videos?part=status`, {
    method: 'PUT', headers: { ...bearer(credential.accessToken), 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: requiredId(videoId), status: youtubeStatus('private', publishAt) }),
  });
}

/**
 * Sets the clip's still frame as the video's thumbnail. YouTube allows custom thumbnails only on channels
 * that verified a phone number, so a refusal is reported, not thrown: the video itself is fine.
 */
export async function setYouTubeThumbnail(credential: DirectCredential, videoId: string, imageUrl: string): Promise<'SET' | 'REFUSED' | 'FAILED'> {
  try {
    const image = await fetch(imageUrl, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
    if (!image.ok) return 'FAILED';
    const bytes = Buffer.from(await image.arrayBuffer());
    if (!bytes.length || bytes.length > 2 * 1024 * 1024) return 'FAILED';
    const res = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(requiredId(videoId))}&uploadType=media`, {
      // fetch sets Content-Length from the bytes; a hand-set one is refused by the undici dispatcher (render-clip putBytes).
      method: 'POST', headers: { ...bearer(credential.accessToken), 'Content-Type': 'image/jpeg' },
      body: bytes, redirect: 'error', signal: AbortSignal.timeout(30_000),
    });
    if (res.ok) return 'SET';
    return res.status === 403 ? 'REFUSED' : 'FAILED';
  } catch {
    return 'FAILED';
  }
}

/**
 * Moves the time Facebook publishes a scheduled Reel at, or (null) deletes the unpublished Reel so it never
 * goes live. Only works while the Reel has not been published.
 */
export async function updateFacebookSchedule(credential: DirectCredential, videoId: string, publishAt: Date | null) {
  const id = requiredId(videoId);
  if (publishAt) {
    const result = await providerRequest<{ success?: boolean }>(`${fb}/${id}`, form({
      scheduled_publish_time: String(Math.floor(publishAt.getTime() / 1000)),
    }, credential.accessToken));
    if (result.success === false) throw new Error('Facebook did not accept the new time');
    return;
  }
  const result = await providerRequest<{ success?: boolean }>(`${fb}/${id}`, { method: 'DELETE', headers: bearer(credential.accessToken) });
  if (result.success === false) throw new Error('Facebook did not remove the Reel');
}
