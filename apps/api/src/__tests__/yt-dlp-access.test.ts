import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import {
  isProxyConnectionFailure, isYouTubeBlocked, noteProxyConnectionFailure, noteYouTubeBlocked, youTubeAccessArgs, youTubeFetch, youTubeProxied,
} from '../engines/editing/yt-dlp-access.js';

describe('reaching YouTube from a blocked server', () => {
  beforeEach(() => {
    vi.stubEnv('YTDLP_POT_URL', '');
    vi.stubEnv('YTDLP_YOUTUBE_CLIENTS', '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('adds nothing when no access setting is set', () => {
    vi.stubEnv('YTDLP_PROXY', '');
    vi.stubEnv('YTDLP_COOKIES_FILE', '');
    vi.stubEnv('YTDLP_POT_URL', '');
    vi.stubEnv('YTDLP_YOUTUBE_CLIENTS', '');
    expect(youTubeAccessArgs()).toEqual([]);
    expect(youTubeProxied()).toBe(false);
  });

  it('passes a proxy URL on, and ignores a value that is not one without logging it', () => {
    vi.stubEnv('YTDLP_COOKIES_FILE', '');
    vi.stubEnv('YTDLP_PROXY', 'http://user:secret@proxy.example:8080');
    expect(youTubeAccessArgs()).toEqual(['--proxy', 'http://user:secret@proxy.example:8080']);
    expect(youTubeProxied()).toBe(true);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('YTDLP_PROXY', 'user:secret@proxy.example:8080');
    expect(youTubeAccessArgs()).toEqual([]);
    vi.stubEnv('YTDLP_PROXY', 'http://user:pass@ip1:port');
    expect(youTubeAccessArgs()).toEqual([]);
    expect(youTubeProxied()).toBe(false);
    expect(warn.mock.calls.flat().join(' ')).not.toContain('secret');
  });

  it('uses the warp service address, and goes direct when set to off', () => {
    vi.stubEnv('YTDLP_COOKIES_FILE', '');
    vi.stubEnv('YTDLP_PROXY', 'http://warp:1080');
    expect(youTubeAccessArgs()).toEqual(['--proxy', 'http://warp:1080']);
    vi.stubEnv('YTDLP_PROXY', 'OFF');
    expect(youTubeAccessArgs()).toEqual([]);
    expect(youTubeProxied()).toBe(false);
  });

  it('uses proxies in the order listed, a backup only while one YouTube bot-checked rests', () => {
    vi.stubEnv('YTDLP_COOKIES_FILE', '');
    vi.stubEnv('YTDLP_PROXY', 'http://a:1@one.example:1, http://b:2@two.example:2,not-a-proxy');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(Array.from({ length: 3 }, () => youTubeAccessArgs()[1])).toEqual(Array(3).fill('http://a:1@one.example:1'));

    noteYouTubeBlocked(['--proxy', 'http://a:1@one.example:1']);
    expect(Array.from({ length: 3 }, () => youTubeAccessArgs()[1])).toEqual(Array(3).fill('http://b:2@two.example:2'));
    noteYouTubeBlocked(['--proxy', 'http://b:2@two.example:2'], Date.now() + 1000);
    // Both resting: the one whose rest ends first is used rather than none.
    expect(youTubeAccessArgs()[1]).toBe('http://a:1@one.example:1');
    expect(warn.mock.calls.flat().join(' ')).not.toMatch(/a:1|b:2|not-a-proxy/);
  });

  it('asks the warp service for a new address when YouTube bot-checks it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'warp-control-'));
    try {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.stubEnv('WARP_CONTROL_DIR', dir);
      noteYouTubeBlocked(['--proxy', 'http://paid:1@proxy.example:8080']);
      expect(existsSync(join(dir, 'rotate'))).toBe(false);
      noteYouTubeBlocked(['--proxy', 'http://warp:1080']);
      expect(existsSync(join(dir, 'rotate'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('asks the warp service to reconnect when the proxy itself drops the connection', () => {
    const dir = mkdtempSync(join(tmpdir(), 'warp-control-'));
    try {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.stubEnv('WARP_CONTROL_DIR', dir);
      noteProxyConnectionFailure(['--proxy', 'http://paid:1@proxy.example:8080']);
      expect(existsSync(join(dir, 'reconnect'))).toBe(false);
      noteProxyConnectionFailure(['--proxy', 'http://warp:1080']);
      expect(existsSync(join(dir, 'reconnect'))).toBe(true);
      expect(existsSync(join(dir, 'rotate'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // The production failure of 2026-12-21, word for word, is a dropped proxy connection and not a bot check.
    const seen = "ERROR: [youtube] AITUq3aW_8w: Unable to download API page: ('Connection aborted.', RemoteDisconnected('Remote end closed connection without response'))";
    expect(isProxyConnectionFailure(seen)).toBe(true);
    expect(isYouTubeBlocked(seen)).toBe(false);
    expect(isProxyConnectionFailure('ERROR: [youtube] x: Video unavailable. This video has been removed by the uploader')).toBe(false);
  });

  it('gives yt-dlp a writable copy of the cookies file, refreshed when it changes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yt-cookies-'));
    try {
      const source = join(dir, 'cookies.txt');
      writeFileSync(source, '# Netscape HTTP Cookie File\nfirst\n');
      vi.stubEnv('YTDLP_PROXY', '');
      vi.stubEnv('YTDLP_COOKIES_FILE', source);
      const [flag, copy] = youTubeAccessArgs();
      expect(flag).toBe('--cookies');
      expect(copy).not.toBe(source);
      expect(readFileSync(copy!, 'utf8')).toContain('first');

      writeFileSync(source, '# Netscape HTTP Cookie File\nsecond\n');
      const later = new Date(Date.now() + 5000);
      utimesSync(source, later, later);
      expect(readFileSync(youTubeAccessArgs()[1]!, 'utf8')).toContain('second');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('points the bgutil plugin at the PO token server and passes player clients on, ignoring bad values', () => {
    vi.stubEnv('YTDLP_PROXY', '');
    vi.stubEnv('YTDLP_COOKIES_FILE', '');
    vi.stubEnv('YTDLP_POT_URL', 'http://pot-provider:4416/');
    vi.stubEnv('YTDLP_YOUTUBE_CLIENTS', 'web, mweb');
    expect(youTubeAccessArgs()).toEqual([
      '--extractor-args', 'youtubepot-bgutilhttp:base_url=http://pot-provider:4416',
      '--extractor-args', 'youtube:player_client=web,mweb',
    ]);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('YTDLP_POT_URL', 'pot-provider:4416');
    vi.stubEnv('YTDLP_YOUTUBE_CLIENTS', 'web;rm -rf');
    expect(youTubeAccessArgs()).toEqual([]);
  });

  it('tells a bot check apart from a removed video', () => {
    expect(isYouTubeBlocked('ERROR: [youtube] rb3N-HIODGM: Sign in to confirm you’re not a bot. This helps protect our community.')).toBe(true);
    expect(isYouTubeBlocked('[debug] [youtube] x: web player response playability status: LOGIN_REQUIRED')).toBe(true);
    expect(isYouTubeBlocked('ERROR: [youtube] x: Video unavailable. This video has been removed by the uploader')).toBe(false);
    // A media download refused with 403 is the address being refused too: it asks WARP for a new one.
    expect(isYouTubeBlocked('Command failed: python [exit 1] ERROR: unable to download video data: HTTP Error 403: Forbidden')).toBe(true);
    // ffmpeg fetches sections for yt-dlp and words the same refusal its own way.
    expect(isYouTubeBlocked('Error opening input files: Server returned 403 Forbidden (access denied)')).toBe(true);
    expect(isYouTubeBlocked('ERROR: [youtube] x: Video unavailable. This content isn’t available, try again later.')).toBe(true);
  });
});

describe('YouTube pages and feeds through the proxy', () => {
  const servers: Server[] = [];
  const listen = (server: Server) => new Promise<number>((resolve) => {
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
  });

  async function proxied() {
    const target = await listen(createServer((_req, res) => res.end('feed')));
    const seen: string[] = [];
    const proxy = createServer((req, res) => {
      // A plain-HTTP request in absolute form, forwarded as it is.
      seen.push(`GET ${req.url}`);
      const url = new URL(req.url ?? '');
      httpRequest({ host: url.hostname, port: url.port, path: url.pathname, method: req.method }, (upstream) => {
        res.writeHead(upstream.statusCode ?? 502, upstream.headers);
        upstream.pipe(res);
      }).end();
    });
    proxy.on('connect', (req, socket) => {
      seen.push(`CONNECT ${req.url}`);
      const [host, port] = (req.url ?? '').split(':');
      const upstream = connect(Number(port), host, () => {
        socket.write('HTTP/1.1 200 Connection Established' + String.fromCharCode(13, 10, 13, 10));
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      upstream.on('error', () => socket.destroy());
    });
    const proxyPort = await listen(proxy);
    return { target, proxyPort, seen };
  }

  it('sends the request through YTDLP_PROXY', async () => {
    const { target, proxyPort, seen } = await proxied();
    vi.stubEnv('YTDLP_PROXY', `http://127.0.0.1:${proxyPort}`);
    const res = await youTubeFetch(`http://127.0.0.1:${target}/feeds/videos.xml`);
    expect(await res.text()).toBe('feed');
    expect(seen.length).toBe(1);
    expect(seen[0]).toContain(`127.0.0.1:${target}`);
  });

  it('goes direct only when no proxy is set', async () => {
    const { target, seen } = await proxied();
    vi.stubEnv('YTDLP_PROXY', 'off');
    const res = await youTubeFetch(`http://127.0.0.1:${target}/feeds/videos.xml`);
    expect(await res.text()).toBe('feed');
    expect(seen).toEqual([]);
  });
});
