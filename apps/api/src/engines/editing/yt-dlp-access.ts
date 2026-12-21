import { copyFileSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProxyAgent, fetch as undiciFetch } from 'undici';

/**
 * How the worker reaches YouTube when YouTube refuses the server's own address ("Sign in to confirm you're not a
 * bot", common on data-centre IPs). Both settings are optional and apply to YouTube only; Twitch and Kick are not
 * blocked and never pay for proxy traffic.
 *
 * - YTDLP_PROXY: in docker-compose.prod.yml http://warp:1080 (Cloudflare WARP, the warp service) unless set; "off"
 *   goes straight from this server. Otherwise an http(s) or socks5 proxy URL (http://user:pass@host:port), or several separated by commas
 *   (characters such as a comma in a password are percent-encoded). A residential or static ISP proxy works; a
 *   data-centre one is usually blocked too. Each yt-dlp run uses one proxy for everything it fetches, later entries
 *   are backups used while earlier ones rest, and a proxy YouTube bot-checks rests for a while (noteYouTubeBlocked);
 *   when it is the warp service, WARP is also asked for a new address. Every YouTube
 *   request then goes through a proxy, including the media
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

// scheme://[user:pass@]host:port, with a numeric port: a placeholder such as host:port is refused, not tried.
const PROXY_PATTERN = /^(https?|socks5h?):\/\/([^\s@\/]+@)?[^\s:@\/]+:\d{1,5}\/?$/i;
const HTTP_URL_PATTERN = /^https?:\/\/[\w.-]+(:\d+)?\/?$/i;
const CLIENTS_PATTERN = /^[a-z_]+(,[a-z_]+)*$/;
const warned = new Set<string>();
let cookiesCopy: { source: string; mtimeMs: number; path: string } | null = null;

function warnOnce(key: string, message: string) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(message);
}

/** Proxies YouTube bot-checked, and when each may be tried again. */
const benched = new Map<string, number>();
export const PROXY_BENCH_MS = 15 * 60_000;

function proxyPool(): string[] {
  const value = process.env['YTDLP_PROXY']?.trim();
  // "off": straight from this server, even where docker-compose.prod.yml would route through the warp service.
  if (!value || value.toLowerCase() === 'off') return [];
  const entries = value.split(/[\s,]+/).filter(Boolean);
  const valid = entries.filter((entry) => PROXY_PATTERN.test(entry));
  // Never log the values: they carry the proxies' passwords.
  if (valid.length < entries.length) {
    warnOnce('proxy', `${entries.length - valid.length} YTDLP_PROXY entr${entries.length - valid.length === 1 ? 'y is' : 'ies are'} not an http(s):// or socks5:// URL and ${entries.length - valid.length === 1 ? 'is' : 'are'} left out`);
  }
  return valid;
}

/**
 * The first proxy, in the order listed, that YouTube has not bot-checked lately: later entries are backups, used only
 * while earlier ones rest (for example WARP first, a paid proxy after it). When all rest, the one whose rest ends first.
 */
function proxyUrl(now = Date.now()): string | null {
  const pool = proxyPool();
  if (!pool.length) return null;
  return pool.find((candidate) => (benched.get(candidate) ?? 0) <= now) ??
    pool.reduce((best, candidate) => (benched.get(candidate) ?? 0) < (benched.get(best) ?? 0) ? candidate : best);
}

/** Leaves the proxy in these yt-dlp arguments out for a while, after YouTube bot-checked a run through it. */
export function noteYouTubeBlocked(args: readonly string[], now = Date.now()) {
  const at = args.indexOf('--proxy');
  const proxy = at >= 0 ? args[at + 1] : undefined;
  if (!proxy) return;
  benched.set(proxy, now + PROXY_BENCH_MS);
  const pool = proxyPool();
  console.warn(`YouTube bot-checked YTDLP_PROXY entry ${pool.indexOf(proxy) + 1} of ${pool.length}; it rests for 15 minutes`);
  if (isWarpProxy(proxy)) writeWarpControl('rotate', now);
}

/**
 * yt-dlp's words for the proxy itself dropping or refusing the connection before YouTube answered (WARP not
 * connected behind its relay), as opposed to YouTube refusing this address.
 */
export function isProxyConnectionFailure(stderr: string): boolean {
  return /RemoteDisconnected|Remote end closed connection|Connection aborted|ProxyError|Tunnel connection failed|Unable to connect to proxy|Connection refused|Connection reset by peer/i.test(stderr);
}

/** The proxy in these yt-dlp arguments dropped the connection: asks the warp service to reconnect (it does so at most once a minute). */
export function noteProxyConnectionFailure(args: readonly string[], now = Date.now()) {
  const at = args.indexOf('--proxy');
  const proxy = at >= 0 ? args[at + 1] : undefined;
  if (!proxy) return;
  const pool = proxyPool();
  console.warn('YTDLP_PROXY entry ' + (pool.indexOf(proxy) + 1) + ' of ' + pool.length + ' dropped the connection; asking it to reconnect');
  if (isWarpProxy(proxy)) writeWarpControl('reconnect', now);
}

function isWarpProxy(proxy: string) {
  try {
    return new URL(proxy).hostname === 'warp';
  } catch {
    return false;
  }
}

/**
 * Asks the warp service, through WARP_CONTROL_DIR (a volume both share), for a new WARP registration ("rotate",
 * which usually leaves from another Cloudflare address; at most every 15 minutes) or a reconnect ("reconnect").
 */
function writeWarpControl(request: 'rotate' | 'reconnect', now: number) {
  const dir = process.env['WARP_CONTROL_DIR']?.trim();
  if (!dir) return;
  try {
    writeFileSync(join(dir, request), String(now));
  } catch (error) {
    warnOnce('warp-control', `Cannot ask the warp service for a new address: ${(error as NodeJS.ErrnoException).code ?? 'error'}`);
  }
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

/**
 * The proxy YouTube requests take right now (null: straight from this server). Work that must keep one address for a
 * while, such as a live window whose signed media URLs only work from the address that asked for them, reads it once
 * and passes it to youTubeAccessArgs and youTubeFetch.
 */
export function currentYouTubeProxy(): string | null {
  return proxyUrl();
}

/**
 * Extra yt-dlp arguments for a YouTube request: proxy, cookies, PO token server and player clients, when set.
 * `pinned` uses that proxy (null: none) instead of the one current now.
 */
export function youTubeAccessArgs(pinned?: string | null): string[] {
  const proxy = pinned === undefined ? proxyUrl() : pinned;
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
  return proxyPool().length > 0;
}

const agents = new Map<string, ProxyAgent>();

/**
 * fetch() for YouTube's own pages and feeds (a watch page, a channel page, the uploads feed) through the same proxy
 * yt-dlp uses, so nothing about YouTube leaves from the server's address while YTDLP_PROXY is set. A socks5 entry
 * cannot carry fetch(): the request then goes direct, as it did before. Official googleapis.com API calls (uploads,
 * statistics) are authorised requests and stay direct. `pinned` uses that proxy (null: none) instead of the current one.
 */
export function youTubeFetch(url: string | URL, init: RequestInit = {}, pinned?: string | null): Promise<Response> {
  const proxy = pinned === undefined ? proxyUrl() : pinned;
  if (!proxy || !/^https?:/i.test(proxy)) return fetch(url, init);
  let agent = agents.get(proxy);
  if (!agent) {
    agent = new ProxyAgent(proxy);
    agents.set(proxy, agent);
  }
  // undici's own fetch: Node's global fetch takes a dispatcher only from the undici version it bundles.
  return undiciFetch(url, { ...(init as unknown as Parameters<typeof undiciFetch>[1]), dispatcher: agent }) as unknown as Promise<Response>;
}

/** yt-dlp's words for YouTube refusing this server (a bot check or a sign-in wall), as opposed to a removed video. */
export function isYouTubeBlocked(stderr: string): boolean {
  // A media download answered 403 is the same refusal of this address (the stream URL is bound to it), not a removed video.
  // ffmpeg, which fetches sections for yt-dlp, words it "Server returned 403 Forbidden"; the last one is YouTube's rate limit.
  return /confirm you.?re not a bot|LOGIN_REQUIRED|Sign in to confirm|HTTP Error 403|Server returned 403|content isn.?t available, try again later/i.test(stderr);
}

/** How long a blocked download waits before its one retry: the warp service checks for a rotation every 10 s. */
export const YOUTUBE_RETRY_AFTER_BLOCK_MS = 30_000;

/** Shown on a recording while YouTube refuses this server; the text lives in @clip-network/shared for the web. */
export { YOUTUBE_BLOCKED_REASON } from '@clip-network/shared';
