import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';

/**
 * Error monitoring for the api, the worker and (through `POST /api/v1/client-errors`) the web app.
 *
 * Events go to any Sentry-compatible service (Sentry, GlitchTip, self-hosted Sentry) named by
 * `ERROR_MONITOR_DSN` (environment or Admin > Integrations). Without it nothing is sent and errors are only
 * logged as before. Everything sent is scrubbed first: email addresses, IP addresses, bearer and basic
 * credentials, anything that looks like a token, secret, password, key or signature, URL query strings and
 * fragments, and long digit runs (card or phone numbers). People are identified only by a one-way hash of
 * their user id, never by name or email. No request bodies, headers or cookies are ever sent.
 */

export type ErrorSource = 'api' | 'worker' | 'web';

export interface ErrorContext {
  /** Where it happened, for example a route ("GET /api/v1/clips/:clipId") or a worker pass name. */
  where?: string;
  workspaceId?: string | null;
  userId?: string | null;
  /** Extra short facts (status codes, kinds). Scrubbed like everything else. */
  extra?: Record<string, string | number | boolean | null | undefined>;
  level?: 'error' | 'warning' | 'fatal';
}

interface Dsn { endpoint: string; publicKey: string }

/** Same event (source + type + first stack frame) at most once per this window. */
const DEDUPE_WINDOW_MS = 60_000;
/** At most this many events per minute per process, so an error loop never floods the service. */
const MAX_EVENTS_PER_MINUTE = 30;
const SEND_TIMEOUT_MS = 5_000;

let cachedDsn: { raw: string; parsed: Dsn | null } | null = null;
const recent = new Map<string, number>();
let windowStart = 0;
let sentInWindow = 0;
let sender: typeof fetch = (...args) => fetch(...args);

/** Parses `https://<public key>@<host>[/<path>]/<project id>` into the envelope endpoint. */
export function parseDsn(raw: string | undefined): Dsn | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const projectId = url.pathname.split('/').filter(Boolean).pop();
    if (!url.username || !projectId || !/^\d+$/.test(projectId)) return null;
    const prefix = url.pathname.slice(0, url.pathname.lastIndexOf(projectId));
    return { endpoint: `${url.protocol}//${url.host}${prefix}api/${projectId}/envelope/`, publicKey: url.username };
  } catch {
    return null;
  }
}

function currentDsn(): Dsn | null {
  const raw = process.env['ERROR_MONITOR_DSN'] ?? '';
  if (cachedDsn?.raw !== raw) cachedDsn = { raw, parsed: parseDsn(raw) };
  return cachedDsn.parsed;
}

export function isErrorMonitorConfigured() {
  return currentDsn() !== null;
}

const SECRET_WORDS = 'token|secret|password|passwd|pwd|api[_-]?key|apikey|signature|authorization|credential|cookie|session|verifier';

/** Removes personal data and secrets from free text (messages, stack traces, route names). */
export function scrubText(input: string, max = 2_000): string {
  return input
    .replace(/(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi, '$1?[redacted]')
    .replace(/\b(bearer|basic)\s+[\w.~+/=-]+/gi, '$1 [redacted]')
    .replace(new RegExp(`\\b([\\w-]*(?:${SECRET_WORDS})[\\w-]*)(["']?\\s*[:=]\\s*["']?)[^\\s"',;&}]+`, 'gi'), '$1$2[redacted]')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[ip]')
    .replace(/\b(?:[a-f0-9]{1,4}:){4,7}[a-f0-9]{1,4}\b/gi, '[ip]')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[token]')
    .replace(/\b(?:sk|rk|pk|whsec|re|AIza|ghp|xox[abp])[_-][\w-]{8,}/g, '[key]')
    .replace(/\b\d{9,}\b/g, '[number]')
    .slice(0, max);
}

/** A one-way, salted hash so the same person groups together without the service learning who it is. */
function anonymousId(userId: string) {
  const salt = process.env['ERROR_MONITOR_SALT'] ?? process.env['JWT_SECRET'] ?? 'clip-network';
  return createHash('sha256').update(`${salt}:${userId}`).digest('hex').slice(0, 16);
}

interface Frame { filename: string; function: string; lineno?: number; colno?: number; in_app: boolean }

/** Stack frames, oldest first as the Sentry format expects, with absolute paths shortened. */
export function parseStack(stack: string | undefined): Frame[] {
  if (!stack) return [];
  const frames: Frame[] = [];
  for (const line of stack.split('\n').slice(1, 40)) {
    // Node/Chrome: "    at fn (file:line:col)"; Firefox/Safari: "fn@file:line:col".
    const match = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line) ?? /^\s*(.*?)@(.+?):(\d+):(\d+)$/.exec(line);
    if (!match) continue;
    const rawFile = match[2]!.replace(/\\/g, '/').replace(/^file:\/\//, '');
    const inApp = !rawFile.includes('node_modules') && !rawFile.startsWith('node:');
    const filename = scrubText(rawFile.replace(/^.*?\/(apps|packages|node_modules)\//, '$1/'), 300);
    frames.push({ filename, function: scrubText(match[1] || '<anonymous>', 200), lineno: Number(match[3]), colno: Number(match[4]), in_app: inApp });
  }
  return frames.reverse();
}

export interface MonitorEvent {
  event_id: string;
  timestamp: number;
  platform: 'node' | 'javascript';
  level: string;
  environment: string;
  release?: string;
  server_name: string;
  tags: Record<string, string>;
  user?: { id: string };
  exception: { values: { type: string; value: string; stacktrace?: { frames: Frame[] } }[] };
  extra: Record<string, string | number | boolean | null>;
}

/** Builds the scrubbed event. Exported for tests; `reportError` is what callers use. */
export function buildEvent(error: unknown, source: ErrorSource, context: ErrorContext = {}, stackOverride?: string): MonitorEvent {
  const err = error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Non-error thrown');
  const frames = parseStack(stackOverride ?? err.stack);
  const tags: Record<string, string> = { source };
  if (context.where) tags['where'] = scrubText(context.where, 200);
  if (context.workspaceId) tags['workspace'] = scrubText(context.workspaceId, 64);
  const extra: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(context.extra ?? {})) {
    if (value === undefined) continue;
    extra[scrubText(key, 60)] = typeof value === 'string' ? scrubText(value, 500) : value;
  }
  const release = process.env['APP_RELEASE'] ?? process.env['GIT_SHA'];
  return {
    event_id: randomUUID().replace(/-/g, ''),
    timestamp: Date.now() / 1000,
    platform: source === 'web' ? 'javascript' : 'node',
    level: context.level ?? 'error',
    environment: process.env['NODE_ENV'] ?? 'development',
    ...(release ? { release: scrubText(release, 80) } : {}),
    // A host name could carry a person's name on a laptop, so it is hashed.
    server_name: createHash('sha256').update(hostname()).digest('hex').slice(0, 12),
    tags,
    ...(context.userId ? { user: { id: anonymousId(context.userId) } } : {}),
    exception: {
      values: [{
        type: scrubText(err.name || 'Error', 100),
        value: scrubText(err.message || 'No message'),
        ...(frames.length ? { stacktrace: { frames } } : {}),
      }],
    },
    extra,
  };
}

function fingerprint(event: MonitorEvent) {
  const value = event.exception.values[0]!;
  const top = value.stacktrace?.frames.at(-1);
  return `${event.tags['source']}|${value.type}|${top ? `${top.filename}:${top.lineno}` : value.value.slice(0, 80)}`;
}

/** True when this event may be sent now (not a repeat within a minute, under the per-minute cap). */
function admit(event: MonitorEvent, now: number) {
  if (now - windowStart >= 60_000) { windowStart = now; sentInWindow = 0; }
  if (sentInWindow >= MAX_EVENTS_PER_MINUTE) return false;
  const key = fingerprint(event);
  const last = recent.get(key);
  if (last !== undefined && now - last < DEDUPE_WINDOW_MS) return false;
  recent.set(key, now);
  if (recent.size > 500) for (const [k, at] of recent) if (now - at >= DEDUPE_WINDOW_MS) recent.delete(k);
  sentInWindow += 1;
  return true;
}

/**
 * Sends one error to the monitoring service when one is set up. Never throws and never waits longer than
 * a few seconds; resolves to whether the event was sent.
 */
export async function reportError(error: unknown, source: ErrorSource, context: ErrorContext = {}, stackOverride?: string): Promise<boolean> {
  try {
    const dsn = currentDsn();
    if (!dsn) return false;
    const event = buildEvent(error, source, context, stackOverride);
    if (!admit(event, Date.now())) return false;
    const body = `${JSON.stringify({ event_id: event.event_id, sent_at: new Date().toISOString() })}\n`
      + `${JSON.stringify({ type: 'event' })}\n${JSON.stringify(event)}\n`;
    const response = await sender(dsn.endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-sentry-envelope',
        'x-sentry-auth': `Sentry sentry_version=7, sentry_client=clip-network/1.0, sentry_key=${dsn.publicKey}`,
      },
      body,
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Catches what nothing else caught in a long-running process (api or worker). Node's behaviour is kept:
 * an uncaught exception or unhandled rejection still stops the process (exit code 1), after a short wait
 * so the report can go out. Docker restarts it.
 */
export function installProcessErrorHandlers(source: ErrorSource) {
  let exiting = false;
  process.on('uncaughtException', (error, origin) => {
    console.error(origin === 'unhandledRejection' ? 'Unhandled promise rejection' : 'Uncaught exception',
      error instanceof Error ? scrubText(`${error.name}: ${error.message}`, 300) : 'UnknownError');
    if (exiting) return;
    exiting = true;
    setTimeout(() => process.exit(1), SEND_TIMEOUT_MS + 500).unref();
    void reportError(error, source, { where: origin, level: 'fatal' }).finally(() => process.exit(1));
  });
}

/** For tests: replace the network call and reset the repeat and rate limits. */
export function setErrorMonitorSenderForTests(fn: typeof fetch | null) {
  sender = fn ?? ((...args) => fetch(...args));
  recent.clear();
  windowStart = 0;
  sentInWindow = 0;
  cachedDsn = null;
}
