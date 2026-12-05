import { readFileSync } from 'node:fs';

/**
 * Country of a request, worked out on our own servers and kept as two letters only.
 *
 * Nothing is sent to a third party. Two sources, in order:
 *  1. A country header set by the CDN or proxy in front of the API (Cloudflare `cf-ipcountry` and the like).
 *     Read only when TRUST_PROXY_HOPS says a proxy we run sits in front, so a visitor cannot pick their own.
 *     GEO_COUNTRY_HEADER overrides the header names (comma separated).
 *  2. A local IP-range file named by GEO_IP_COUNTRY_FILE: CSV rows of `start,end,CC`, either addresses
 *     (DB-IP "IP to Country Lite") or decimal numbers (IP2Location LITE DB1). Loaded once, looked up in memory.
 *
 * The admin globe aggregates these codes by country; the IP address itself never leaves the session row.
 */

const DEFAULT_HEADERS = ['cf-ipcountry', 'x-vercel-ip-country', 'cloudfront-viewer-country', 'x-appengine-country'];
// Placeholder codes CDNs use for unknown, Tor and anonymous traffic.
const NOT_A_COUNTRY = new Set(['XX', 'T1', 'A1', 'A2', 'O1', 'ZZ', 'EU', 'AP']);

export function normalizeCountry(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) && !NOT_A_COUNTRY.has(code) ? code : null;
}

function headerNames() {
  const configured = (process.env['GEO_COUNTRY_HEADER'] ?? '').split(',').map((name) => name.trim().toLowerCase()).filter(Boolean);
  return configured.length ? configured : DEFAULT_HEADERS;
}

function behindTrustedProxy() {
  const hops = Number(process.env['TRUST_PROXY_HOPS'] ?? 0);
  return Number.isSafeInteger(hops) && hops > 0;
}

// ---------------------------------------------------------------------------------------------------------------
// IP parsing

export function parseIpv4(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = value * 256 + n;
  }
  return value;
}

export function parseIpv6(ip: string): bigint | null {
  const address = ip.split('%')[0]!.toLowerCase();
  if (!address.includes(':')) return null;
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const toGroups = (part: string) => (part ? part.split(':') : []);
  let head = toGroups(halves[0]!);
  let tail = halves.length === 2 ? toGroups(halves[1]!) : [];
  // An embedded IPv4 tail (::ffff:1.2.3.4) counts as two groups.
  const last = (halves.length === 2 ? tail : head).at(-1);
  if (last && last.includes('.')) {
    const v4 = parseIpv4(last);
    if (v4 === null) return null;
    const groups = [Math.floor(v4 / 65536).toString(16), (v4 % 65536).toString(16)];
    if (halves.length === 2) tail = [...tail.slice(0, -1), ...groups];
    else head = [...head.slice(0, -1), ...groups];
  }
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    value = (value << 16n) | BigInt(parseInt(group, 16));
  }
  return value;
}

/** True for loopback, private, link-local and other addresses no country can be found for. */
export function isNonPublicIp(ip: string): boolean {
  const mapped = ip.toLowerCase().startsWith('::ffff:') ? ip.slice(7) : ip;
  const v4 = parseIpv4(mapped);
  if (v4 !== null) {
    const a = Math.floor(v4 / 16777216);
    const b = Math.floor(v4 / 65536) % 256;
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || a >= 224;
  }
  const v6 = parseIpv6(ip);
  if (v6 === null) return true;
  return v6 === 0n || v6 === 1n || (v6 >> 121n) === 0x7en /* fc00::/7 */ || (v6 >> 118n) === 0x3fan /* fe80::/10 */;
}

// ---------------------------------------------------------------------------------------------------------------
// Local range file

export interface RangeTable {
  v4Start: Float64Array; v4End: Float64Array; v4Country: string[];
  v6Start: bigint[]; v6End: bigint[]; v6Country: string[];
}

let table: RangeTable | null | undefined;
let tablePath: string | undefined;

function unquote(field: string) {
  return field.trim().replace(/^"|"$/g, '');
}

/** Parses the CSV text of a range file. Exposed for tests. */
export function parseRangeFile(text: string): RangeTable {
  const v4: Array<[number, number, string]> = [];
  const v6: Array<[bigint, bigint, string]> = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const [rawStart, rawEnd, rawCountry] = line.split(',').map(unquote);
    const country = normalizeCountry(rawCountry);
    if (!rawStart || !rawEnd || !country) continue;
    if (/^\d+$/.test(rawStart) && /^\d+$/.test(rawEnd)) {
      const start = BigInt(rawStart);
      const end = BigInt(rawEnd);
      if (end <= 0xffffffffn) v4.push([Number(start), Number(end), country]);
      else v6.push([start, end, country]);
      continue;
    }
    const start4 = parseIpv4(rawStart);
    const end4 = parseIpv4(rawEnd);
    if (start4 !== null && end4 !== null) { v4.push([start4, end4, country]); continue; }
    const start6 = parseIpv6(rawStart);
    const end6 = parseIpv6(rawEnd);
    if (start6 !== null && end6 !== null) v6.push([start6, end6, country]);
  }
  v4.sort((x, y) => x[0] - y[0]);
  v6.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  return {
    v4Start: Float64Array.from(v4.map((row) => row[0])), v4End: Float64Array.from(v4.map((row) => row[1])), v4Country: v4.map((row) => row[2]),
    v6Start: v6.map((row) => row[0]), v6End: v6.map((row) => row[1]), v6Country: v6.map((row) => row[2]),
  };
}

function loadTable(): RangeTable | null {
  const path = process.env['GEO_IP_COUNTRY_FILE']?.trim();
  if (!path) return null;
  if (table !== undefined && tablePath === path) return table;
  tablePath = path;
  try {
    table = parseRangeFile(readFileSync(path, 'utf8'));
  } catch {
    table = null;
  }
  return table;
}

function search<T extends number | bigint>(starts: ArrayLike<T>, ends: ArrayLike<T>, value: T): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid]! > value) hi = mid - 1;
    else if (ends[mid]! < value) lo = mid + 1;
    else return mid;
  }
  return -1;
}

export function lookupIpCountry(ip: string | null | undefined, ranges: RangeTable | null = loadTable()): string | null {
  if (!ip || !ranges || isNonPublicIp(ip)) return null;
  const mapped = ip.toLowerCase().startsWith('::ffff:') ? ip.slice(7) : ip;
  const v4 = parseIpv4(mapped);
  if (v4 !== null) {
    const at = search(ranges.v4Start, ranges.v4End, v4);
    return at >= 0 ? ranges.v4Country[at]! : null;
  }
  const v6 = parseIpv6(ip);
  if (v6 === null) return null;
  const at = search(ranges.v6Start, ranges.v6End, v6);
  return at >= 0 ? ranges.v6Country[at]! : null;
}

/** The country of a request, or null when no source knows it. Never throws. */
export function countryFromRequest(request: { ip?: string; headers: Record<string, string | string[] | undefined> }): string | null {
  try {
    if (behindTrustedProxy()) {
      for (const name of headerNames()) {
        const raw = request.headers[name];
        const code = normalizeCountry(Array.isArray(raw) ? raw[0] : raw);
        if (code) return code;
      }
    }
    return lookupIpCountry(request.ip);
  } catch {
    return null;
  }
}

/** Which location sources are switched on, for the admin health page. */
export function geoSourceStatus() {
  const ranges = loadTable();
  return {
    proxyHeader: behindTrustedProxy(),
    rangeFile: Boolean(process.env['GEO_IP_COUNTRY_FILE']?.trim()),
    rangeFileLoaded: Boolean(ranges && (ranges.v4Start.length || ranges.v6Start.length)),
    rangeCount: ranges ? ranges.v4Start.length + ranges.v6Start.length : 0,
  };
}

/** Forget the loaded range file (tests). */
export function resetGeoCache() {
  table = undefined;
  tablePath = undefined;
}
