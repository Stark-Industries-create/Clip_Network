import path from 'node:path';
import type { NextConfig } from 'next';

const isDev = process.env.NODE_ENV !== 'production';

/** Origin of a URL, or undefined when it is empty or relative. */
function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

// The browser talks to the API and to presigned storage URLs. In the production stack both are on
// the app's own origin (nginx serves /api, Caddy serves the bucket); elsewhere they may not be.
const connectSources = new Set<string>(["'self'"]);
const apiOrigin = originOf(process.env.NEXT_PUBLIC_API_BASE_URL);
if (apiOrigin) connectSources.add(apiOrigin);
for (const extra of (process.env.NEXT_PUBLIC_CSP_CONNECT_SRC ?? '').split(/\s+/)) {
  if (extra) connectSources.add(extra);
}
if (isDev) {
  // Local API, a local S3 server (if any) and the dev server's hot-reload socket.
  connectSources.add('http://localhost:*');
  connectSources.add('http://127.0.0.1:*');
  connectSources.add('ws://localhost:*');
  connectSources.add('ws://127.0.0.1:*');
}

// Keep in step with nginx/nginx.prod.conf. Next.js inlines its bootstrap scripts, so script-src needs
// 'unsafe-inline' (nonces are not used); dev mode also needs 'unsafe-eval' for fast refresh.
// 'wasm-unsafe-eval' lets the editor compile the caption renderer (libass as WebAssembly), which runs in
// a worker loaded from this origin; it does not allow eval() of JavaScript.
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${isDev ? " 'unsafe-eval'" : ''}`,
  "worker-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: https:${isDev ? ' http://localhost:* http://127.0.0.1:*' : ''}`,
  `media-src 'self' blob: https:${isDev ? ' http://localhost:* http://127.0.0.1:*' : ''}`,
  "font-src 'self' data:",
  `connect-src ${[...connectSources].join(' ')}`,
  'frame-src https://www.youtube-nocookie.com https://www.youtube.com https://player.twitch.tv',
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  ...(isDev ? [] : ['upgrade-insecure-requests']),
].join('; ');

const securityHeaders = [
  { key: 'Content-Security-Policy', value: contentSecurityPolicy },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()',
  },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  ...(isDev ? [] : [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }]),
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Self-contained server bundle for the slim Docker image: Dockerfile.web sets NEXT_OUTPUT=standalone.
  // Opt-in because building it copies pnpm's symlinks, which Windows only allows with Developer Mode.
  // The tracing root is the monorepo root so workspace packages (@clip-network/shared) are included.
  output: process.env.NEXT_OUTPUT === 'standalone' ? 'standalone' : undefined,
  outputFileTracingRoot: path.join(__dirname, '../..'),
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default nextConfig;
