/**
 * The page Content-Security-Policy, built per request with a fresh nonce (src/middleware.ts). Next.js puts the
 * nonce on its own bootstrap and chunk scripts, and 'strict-dynamic' lets those load the rest, so no inline
 * script without the nonce runs: 'unsafe-inline' is gone from script-src. Pure, for tests.
 *
 * style-src keeps 'unsafe-inline': React style props and the chart library set inline styles, and injected
 * CSS cannot run code. 'wasm-unsafe-eval' lets the editor compile the caption renderer (libass as WebAssembly)
 * in a worker from this origin; it does not allow eval() of JavaScript.
 */
export interface CspOptions {
  nonce: string;
  isDev: boolean;
  /** NEXT_PUBLIC_API_BASE_URL: the API's origin is allowed in connect-src; plain http turns off upgrade-insecure-requests. */
  apiBaseUrl?: string;
  /** NEXT_PUBLIC_CSP_CONNECT_SRC: space-separated origins (the object store) the browser uploads to and plays from. */
  extraConnectSrc?: string;
}

function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/** Paddle checkout: Paddle.js (added by our own code, so trusted through 'strict-dynamic'), its stylesheet, its
 * API calls and the checkout frame (live and sandbox). */
const PADDLE_HOSTS = 'https://*.paddle.com';

export function buildContentSecurityPolicy({ nonce, isDev, apiBaseUrl, extraConnectSrc }: CspOptions) {
  const connect = new Set<string>(["'self'"]);
  const apiOrigin = originOf(apiBaseUrl);
  if (apiOrigin) connect.add(apiOrigin);
  // Only plain origins: a value such as "https://x; script-src *" would otherwise add a directive of its own
  // (found by csp.property.test.ts).
  const extra = (extraConnectSrc ?? '').split(/\s+/).filter((token) => /^(https?|wss?):\/\/[A-Za-z0-9.*-]+(:(\d{1,5}|\*))?\/?$/.test(token));
  for (const origin of extra) connect.add(origin);
  connect.add(PADDLE_HOSTS);
  // Media and thumbnails come from https: storage (R2). A plain-http store (local MinIO) is named explicitly.
  const plainMedia = extra.filter((origin) => origin.startsWith('http://'));
  if (isDev) {
    for (const origin of ['http://localhost:*', 'http://127.0.0.1:*', 'ws://localhost:*', 'ws://127.0.0.1:*']) connect.add(origin);
    plainMedia.push('http://localhost:*', 'http://127.0.0.1:*');
  }
  const mediaHosts = ['blob:', 'https:', ...new Set(plainMedia)].join(' ');
  // Over plain http (development, the local test stack) upgrading would break every request.
  const upgrade = !isDev && !(apiBaseUrl ?? '').startsWith('http://');
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval'${isDev ? " 'unsafe-eval'" : ''}`,
    "worker-src 'self'",
    `style-src 'self' 'unsafe-inline' ${PADDLE_HOSTS}`,
    `img-src 'self' data: ${mediaHosts}`,
    `media-src 'self' ${mediaHosts}`,
    "font-src 'self' data:",
    `connect-src ${[...connect].join(' ')}`,
    `frame-src https://www.youtube-nocookie.com https://www.youtube.com https://player.twitch.tv ${PADDLE_HOSTS}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    ...(upgrade ? ['upgrade-insecure-requests'] : []),
  ].join('; ');
}
