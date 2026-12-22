import path from 'node:path';
import type { NextConfig } from 'next';

const isDev = process.env.NODE_ENV !== 'production';

// The Content-Security-Policy is set per request with a fresh script nonce by src/middleware.ts (built in
// src/lib/csp.ts); these are the other security headers, the same on every response.
const securityHeaders = [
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
  // Every page renders per request, and Next.js otherwise streams the title, description, canonical and
  // social-card tags into the body after </head> (seen in production for browsers, Googlebot and AI crawlers
  // alike). Matching every user agent keeps them inside <head>, where search and answer engines read them.
  htmlLimitedBots: /.*/,
  // Self-contained server bundle for the slim Docker image: Dockerfile.web sets NEXT_OUTPUT=standalone.
  // Opt-in because building it copies pnpm's symlinks, which Windows only allows with Developer Mode.
  // The tracing root is the monorepo root so workspace packages (@clip-network/shared) are included.
  output: process.env.NEXT_OUTPUT === 'standalone' ? 'standalone' : undefined,
  outputFileTracingRoot: path.join(__dirname, '../..'),
  async redirects() {
    // /opus-clip-alternative was a redirect to /vs-opusclip; it is now its own alternatives page.
    return [
      { source: '/settings', destination: '/settings/workspace', permanent: false },
      // Styles moved out of Settings: they are picked where clips are made.
      { source: '/settings/styles', destination: '/styles', permanent: false },
    ];
  },
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      // The editor's caption fonts are large (Chinese, Japanese and Korean are 19 MB) and change only with the image.
      { source: '/caption-fonts/:file*', headers: [{ key: 'Cache-Control', value: 'public, max-age=2592000' }] },
    ];
  },
};

export default nextConfig;
