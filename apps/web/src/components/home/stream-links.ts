/**
 * A quick look at a pasted link before it is sent anywhere: is it a Twitch, Kick or YouTube page, and is it
 * something the clipper can take? Channels and full replays (VODs) can be clipped. Clips and Shorts are already
 * short, and the replay API turns them down (apps/api/src/engines/editing/recording-sources.ts
 * parseRecordingLink), so they are caught here with a plain message instead.
 */

import { parseChannelLink } from '../../lib/channel-link';

const STREAM_HOSTS = new Set(['twitch.tv', 'clips.twitch.tv', 'kick.com', 'youtube.com', 'youtu.be']);

export const UNSUPPORTED_LINK_MESSAGE = 'Paste a Twitch, Kick or YouTube link: a channel or a full replay.';
export const CLIP_LINK_MESSAGE = 'That link is a clip, which is already short. Paste the full replay or the channel instead.';

function toUrl(raw: string): URL | null {
  const value = raw.trim();
  if (!value || /\s/.test(value)) return null;
  try {
    return new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    return null;
  }
}

/** True for a Twitch clip, a Kick clip, a YouTube clip or a YouTube Short. */
export function isShortClipLink(raw: string): boolean {
  const url = toUrl(raw);
  if (!url) return false;
  const host = url.hostname.toLowerCase().replace(/^(www\.|m\.)/, '');
  const parts = url.pathname.split('/').filter(Boolean);
  if (host === 'clips.twitch.tv') return true;
  if (host === 'twitch.tv') return parts[1] === 'clip';
  if (host === 'kick.com') return parts[1] === 'clips' || url.searchParams.has('clip');
  if (host === 'youtube.com') return parts[0] === 'shorts' || parts[0] === 'clip';
  return false;
}

/**
 * The video link in pasted text, when that is all it is: one finished video the clipper can open at once. Null for a
 * channel (adding one changes the workspace, so it waits for the button), a clip or Short, or any other text.
 */
export function pastedVideo(text: string): string | null {
  const link = text.trim();
  return toUrl(link) && !isShortClipLink(link) && parseChannelLink(link).kind === 'recording' ? link : null;
}

/** Why a pasted link cannot be clipped, or null when it looks fine to send on. */
export function streamLinkProblem(raw: string): string | null {
  const url = toUrl(raw);
  if (!url) return UNSUPPORTED_LINK_MESSAGE;
  const host = url.hostname.toLowerCase().replace(/^(www\.|m\.)/, '');
  if (!STREAM_HOSTS.has(host)) return UNSUPPORTED_LINK_MESSAGE;
  if (isShortClipLink(raw)) return CLIP_LINK_MESSAGE;
  // Same reading as the dashboard paste bar: a bare site, a channel page that is not a channel, or a replay link
  // without its id would only fail after sign-up, so it is caught here.
  const parsed = parseChannelLink(raw);
  if (parsed.kind === 'unknown') return UNSUPPORTED_LINK_MESSAGE;
  if (parsed.kind === 'recording' && !hasRecordingId(url, host)) return UNSUPPORTED_LINK_MESSAGE;
  return null;
}

/** A replay link that names one recording: a Twitch VOD number, a Kick video id or a YouTube video id. */
function hasRecordingId(url: URL, host: string): boolean {
  const parts = url.pathname.split('/').filter(Boolean);
  if (host === 'twitch.tv') return /^\d+$/.test(parts[0] === 'videos' ? parts[1] ?? '' : parts[2] ?? '');
  if (host === 'kick.com') return /^[\w-]{8,}$/.test(parts[2] ?? '');
  if (host === 'youtu.be') return /^[\w-]{6,}$/.test(parts[0] ?? '');
  if (parts[0] === 'watch') return /^[\w-]{6,}$/.test(url.searchParams.get('v') ?? '');
  if (parts[0] === 'live') return /^[\w-]{6,}$/.test(parts[1] ?? '');
  return false;
}

/** The id of the one YouTube video a link names, or null for a channel, a Short or another site. */
export function youTubeVideoId(raw: string): string | null {
  const url = toUrl(raw);
  if (!url) return null;
  const host = url.hostname.toLowerCase().replace(/^(www\.|m\.)/, '');
  const parts = url.pathname.split('/').filter(Boolean);
  const id = host === 'youtu.be' ? parts[0]
    : host !== 'youtube.com' ? null
      : parts[0] === 'watch' ? url.searchParams.get('v') : parts[0] === 'live' ? parts[1] : null;
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

/** Seconds as a video time: 65 is "1:05", 3725 is "1:02:05". */
export function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const pad = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}
