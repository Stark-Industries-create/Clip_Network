import { copyFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * How the worker reaches YouTube when YouTube refuses the server's own address ("Sign in to confirm you're not a
 * bot", common on data-centre IPs). Both settings are optional and apply to YouTube only; Twitch and Kick are not
 * blocked and never pay for proxy traffic.
 *
 * - YTDLP_PROXY: an http(s) or socks5 proxy URL (http://user:pass@host:port). A residential or ISP proxy works;
 *   a data-centre one is usually blocked too. Every YouTube request then goes through it, including the media
 *   itself: YouTube's media URLs only work from the address that asked for them, so the fast paths that fetch
 *   media URLs directly (fast-audio.ts, fast-section.ts) are skipped and yt-dlp downloads instead. An http(s)
 *   proxy is also passed on to ffmpeg for section downloads; socks5 is not, so prefer http(s).
 * - YTDLP_COOKIES_FILE: a Netscape cookies.txt exported from a spare YouTube account (never a personal one: YouTube
 *   rotates or bans accounts used this way). yt-dlp writes the jar back after each run, so it is given a writable
 *   copy; the original can stay read-only. Media URLs still come from the server's address, so the fast paths stay.
 * - YTDLP_POT_URL: a bgutil PO token server (the pot-provider service, http://pot-provider:4416). yt-dlp's
 *   bgutil plugin asks it for the proof-of-origin tokens YouTube's BotGuard wants. Free and on by default in
 *   docker-compose.prod.yml; it does not always pass a bot check on a flagged data-centre address by itself.
 * - YTDLP_YOUTUBE_CLIENTS: YouTube player clients to try, comma separated (for example "web,mweb"). Empty leaves
 *   yt-dlp's own default, which it keeps current with YouTube.
 *
 * Media URLs carry the address that asked for them, so a split (metadata through the proxy, media direct) is
 * refused by YouTube: with a proxy, everything for that recording goes through it.
 */

const PROXY_PATTERN = /^(https?|socks5h?):\/\/[^\s]+$/i;
const HTTP_URL_PATTERN = /^https?:\/\/[\w.-]+(:\d+)?\/?$/i;
const CLIENTS_PATTERN = /^[a-z_]+(,[a-z_]+)*$/;
const warned = new Set<string>();
let cookiesCopy: { source: string; mtimeMs: number; path: string } | null = null;

function warnOnce(key: string, message: string) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(message);
}

function proxyUrl(): string | null {
  const value = process.env['YTDLP_PROXY']?.trim();
  if (!value) return null;
  if (PROXY_PATTERN.test(value)) return value;
  // Never log the value: it carries the proxy's password.
  warnOnce('proxy', 'YTDLP_PROXY is not an http(s):// or socks5:// URL; YouTube is reached without a proxy');
  return null;
}

/** A writable copy of the cookies file, refreshed when the original changes; null when none is set or readable. */
function cookiesPath(): string | null {
  const source = process.env['YTDLP_COOKIES_FILE']?.trim();
  if (!source) return null;
  try {
    if (!existsSync(source)) throw new Error('missing');
    const { mtimeMs } = statSync(source);
    if (cookiesCopy?.source !== source || cookiesCopy.mtimeMs !== mtimeMs) {
      const path = join(tmpdir(), 'clip-network-youtube-cookies.txt');
      copyFileSync(source, path);
      cookiesCopy = { source, mtimeMs, path };
    }
    return cookiesCopy.path;
  } catch {
    warnOnce('cookies', 'YTDLP_COOKIES_FILE cannot be read; YouTube is reached without cookies');
    return null;
  }
}

function potServerUrl(): string | null {
  const value = process.env['YTDLP_POT_URL']?.trim();
  if (!value) return null;
  if (HTTP_URL_PATTERN.test(value)) return value.replace(/\/$/, '');
  warnOnce('pot', 'YTDLP_POT_URL is not an http(s):// address; YouTube is reached without PO tokens');
  return null;
}

function playerClients(): string | null {
  const value = process.env['YTDLP_YOUTUBE_CLIENTS']?.trim().toLowerCase().replace(/\s+/g, '');
  if (!value) return null;
  if (CLIENTS_PATTERN.test(value)) return value;
  warnOnce('clients', 'YTDLP_YOUTUBE_CLIENTS is not a comma-separated list of client names; yt-dlp picks its own');
  return null;
}

/** Extra yt-dlp arguments for a YouTube request: proxy, cookies, PO token server and player clients, when set. */
export function youTubeAccessArgs(): string[] {
  const proxy = proxyUrl();
  const cookies = cookiesPath();
  const pot = potServerUrl();
  const clients = playerClients();
  return [
    ...(proxy ? ['--proxy', proxy] : []),
    ...(cookies ? ['--cookies', cookies] : []),
    ...(pot ? ['--extractor-args', `youtubepot-bgutilhttp:base_url=${pot}`] : []),
    ...(clients ? ['--extractor-args', `youtube:player_client=${clients}`] : []),
  ];
}

/**
 * True when YouTube media must come through the proxy: the fast paths that fetch YouTube's media URLs from the
 * server's own address would be refused, so yt-dlp downloads instead.
 */
export function youTubeProxied(): boolean {
  return proxyUrl() !== null;
}

/** yt-dlp's words for YouTube refusing this server (a bot check or a sign-in wall), as opposed to a removed video. */
export function isYouTubeBlocked(stderr: string): boolean {
  return /confirm you.?re not a bot|LOGIN_REQUIRED|Sign in to confirm/i.test(stderr);
}

/** Shown on a recording while YouTube refuses this server. */
export const YOUTUBE_BLOCKED_REASON =
  'YouTube is refusing downloads from this server (a bot check). We keep trying; an admin can route YouTube through a proxy.';
