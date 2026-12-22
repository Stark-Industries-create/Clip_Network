/** Reading a pasted Twitch, YouTube or Kick link. Pure, so the paste boxes and their tests share it. */

export type Platform = 'TWITCH' | 'YOUTUBE' | 'KICK';
export type ParsedLink =
  | { kind: 'channel'; platform: Platform; handle: string; channelUrl: string }
  | { kind: 'recording'; platform: Platform }
  | { kind: 'unknown' };

const RESERVED_TWITCH = new Set(['videos', 'directory', 'settings', 'p', 'search', 'downloads', 'jobs', 'turbo', 'subscriptions', 'inventory', 'wallet']);

/** Reads a pasted Twitch, YouTube or Kick link: a channel to watch, a single recording, or neither. */
export function parseChannelLink(raw: string): ParsedLink {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  } catch {
    return { kind: 'unknown' };
  }
  const host = url.hostname.toLowerCase().replace(/^(www\.|m\.)/, '');
  const parts = url.pathname.split('/').filter(Boolean);
  if (host === 'twitch.tv') {
    if (parts[0] === 'videos' || parts[1] === 'clip' || (parts[1] === 'videos' && parts[2])) return { kind: 'recording', platform: 'TWITCH' };
    const name = parts[0]?.toLowerCase();
    if (name && /^[a-z0-9_]{3,25}$/.test(name) && !RESERVED_TWITCH.has(name)) {
      return { kind: 'channel', platform: 'TWITCH', handle: name, channelUrl: `https://www.twitch.tv/${name}` };
    }
  }
  if (host === 'kick.com') {
    if (parts[1] === 'videos' || parts[1] === 'clips') return { kind: 'recording', platform: 'KICK' };
    const name = parts[0]?.toLowerCase();
    if (name && /^[a-z0-9_-]{3,30}$/.test(name)) return { kind: 'channel', platform: 'KICK', handle: name, channelUrl: `https://kick.com/${name}` };
  }
  if (host === 'youtube.com' || host === 'youtu.be') {
    if (host === 'youtu.be' || parts[0] === 'watch' || parts[0] === 'live' || parts[0] === 'shorts') return { kind: 'recording', platform: 'YOUTUBE' };
    if (parts[0]?.startsWith('@') && /^@[\w.-]{3,30}$/.test(parts[0])) {
      return { kind: 'channel', platform: 'YOUTUBE', handle: parts[0].slice(1), channelUrl: `https://www.youtube.com/${parts[0]}` };
    }
    if (parts[0] === 'channel' && parts[1] && /^UC[\w-]{20,}$/.test(parts[1])) {
      return { kind: 'channel', platform: 'YOUTUBE', handle: parts[1], channelUrl: `https://www.youtube.com/channel/${parts[1]}` };
    }
  }
  return { kind: 'unknown' };
}

/** Where one pasted video plays in the page, known from its link alone; null for platforms without such a player. */
export function linkEmbed(raw: string): { kind: 'YOUTUBE' | 'TWITCH'; id: string } | null {
  const parsed = parseChannelLink(raw);
  if (parsed.kind !== 'recording' || parsed.platform === 'KICK') return null;
  const url = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  const parts = url.pathname.split('/').filter(Boolean);
  if (parsed.platform === 'TWITCH') {
    const id = parts[parts.indexOf('videos') + 1];
    return parts.includes('videos') && id && /^\d+$/.test(id) ? { kind: 'TWITCH', id } : null;
  }
  const id = url.hostname.endsWith('youtu.be') ? parts[0] : parts[0] === 'watch' ? url.searchParams.get('v') : parts[1];
  return id && /^[\w-]{11}$/.test(id) ? { kind: 'YOUTUBE', id } : null;
}
