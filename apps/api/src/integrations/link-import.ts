import { createWriteStream } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { get, type RequestOptions } from 'node:https';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import { pipeline } from 'node:stream/promises';
import { assertSafeExternalUrl, isPrivateAddress } from '../auth.js';

/** Redirects followed before a link is given up on (Drive and Dropbox use two or three). */
const MAX_REDIRECTS = 6;

/** Why a link could not be imported, in words for the person who pasted it. */
export class LinkImportError extends Error {}

const NOT_PUBLIC = 'That link can\'t be used. Paste a public https link to the video.';

/**
 * The direct download for a share link: Google Drive and Dropbox share pages become their download URLs;
 * any other https link is used as it is. Null when the text is not an https link.
 */
export function downloadUrlFor(raw: string): string | null {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  if (host === 'drive.google.com' || host === 'docs.google.com') {
    const id = /\/file\/d\/([\w-]{10,})/.exec(url.pathname)?.[1] ?? url.searchParams.get('id');
    return id && /^[\w-]{10,}$/.test(id) ? `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t` : null;
  }
  if (host === 'dropbox.com' || host === 'www.dropbox.com') {
    url.searchParams.set('dl', '1');
    return url.toString();
  }
  return url.toString();
}

/**
 * The socket's own DNS lookup: refuses private, loopback and link-local addresses. The address checked is the
 * one connected to, so a DNS answer that changes between a check and the connection (rebinding) cannot point
 * the download at an internal service.
 */
export const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { family: options.family, hints: options.hints, all: true, verbatim: true }, (error, addresses: LookupAddress[]) => {
    if (error) return callback(error, '', 0);
    if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
      return callback(Object.assign(new Error('Address is not public'), { code: 'EADDRNOTPUBLIC' }), '', 0);
    }
    if (options.all) return (callback as unknown as (e: null, list: LookupAddress[]) => void)(null, addresses);
    return callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

/** A file name from a Content-Disposition header, if it gives one. */
export function dispositionFileName(header: string | undefined) {
  if (!header) return null;
  const encoded = /filename\*=(?:UTF-8'')?([^;]+)/i.exec(header)?.[1];
  if (encoded) { try { return decodeURIComponent(encoded.trim().replace(/^"|"$/g, '')); } catch { /* use the plain name */ } }
  return /filename="?([^";]+)"?/i.exec(header)?.[1]?.trim() ?? null;
}

function open(url: string, options: RequestOptions) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const request = get(url, options, resolve);
    request.on('timeout', () => request.destroy(new Error('Link timed out')));
    request.on('error', reject);
  }).catch((error: unknown) => {
    if ((error as { code?: string }).code === 'EADDRNOTPUBLIC') throw new LinkImportError(NOT_PUBLIC);
    throw new LinkImportError('We couldn\'t reach that link. Check that it opens in a private browser window.');
  });
}

/**
 * Downloads a public video link to `target`: https only, every redirect checked again, at most `maxBytes`,
 * and only a file (a web page, such as a sign-in page or Drive's "can't scan this file" page, is refused with
 * a reason the person can act on).
 */
export async function downloadPublicVideo(rawUrl: string, target: string, options: { maxBytes: number; signal?: AbortSignal; timeoutMs?: number }) {
  const tooLarge = `That video is larger than ${Math.round(options.maxBytes / 1024 ** 3)} GB.`;
  let url = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^\[|\]$/g, '');
    if (parsed.protocol !== 'https:' || !assertSafeExternalUrl(url).safe || (isIP(host) && isPrivateAddress(host))) throw new LinkImportError(NOT_PUBLIC);
    const response = await open(url, {
      lookup: publicOnlyLookup, timeout: 30_000,
      headers: { 'User-Agent': 'ClipNetwork-Import/1.0', Accept: 'video/*,application/octet-stream;q=0.9,*/*;q=0.1' },
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const status = response.statusCode ?? 0;
    if (status >= 300 && status < 400 && response.headers.location) {
      response.resume();
      url = new URL(response.headers.location, url).toString();
      continue;
    }
    if (status === 401 || status === 403 || status === 404) {
      response.resume();
      throw new LinkImportError('The video is not shared publicly. Set it to "Anyone with the link" and try again.');
    }
    if (status < 200 || status >= 300) {
      response.resume();
      throw new LinkImportError(`The link answered with an error (HTTP ${status}). Check it and try again.`);
    }
    const contentType = String(response.headers['content-type'] ?? '').toLowerCase();
    if (contentType.startsWith('text/') || contentType.includes('html')) {
      response.resume();
      throw new LinkImportError('That link opens a web page, not a video file. Use a direct download link, or a Google Drive or Dropbox share link set to "Anyone with the link".');
    }
    if (Number(response.headers['content-length'] ?? 0) > options.maxBytes) {
      response.resume();
      throw new LinkImportError(tooLarge);
    }
    let bytes = 0;
    response.on('data', (chunk: Buffer) => {
      bytes += chunk.byteLength;
      if (bytes > options.maxBytes) response.destroy(new LinkImportError(tooLarge));
    });
    const timer = setTimeout(() => response.destroy(new LinkImportError('The download took too long. Try a smaller file.')), options.timeoutMs ?? 30 * 60_000);
    try {
      await pipeline(response, createWriteStream(target));
    } catch (error) {
      if (error instanceof LinkImportError) throw error;
      throw new LinkImportError('The download stopped before it finished. Try again.');
    } finally {
      clearTimeout(timer);
    }
    if (!bytes) throw new LinkImportError('That link gave an empty file.');
    return { bytes, fileName: dispositionFileName(response.headers['content-disposition']) };
  }
  throw new LinkImportError('That link redirects too many times.');
}
