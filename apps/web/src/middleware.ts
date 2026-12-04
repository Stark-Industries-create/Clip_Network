import { NextResponse, type NextRequest } from 'next/server';
import { buildContentSecurityPolicy } from '@/lib/csp';

/**
 * A fresh CSP nonce for every page. Next.js reads the policy from the request header and puts the nonce on
 * the scripts it renders; the same policy goes back on the response. Static files (paths with a dot,
 * /_next/static) and prefetches skip this: they are not documents, so they carry no policy.
 */
const PUBLIC_PATHS = new Set(['/', '/product', '/pricing', '/docs', '/register', '/terms', '/privacy']);

export function middleware(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const policy = buildContentSecurityPolicy({
    nonce,
    isDev: process.env.NODE_ENV !== 'production',
    apiBaseUrl: process.env.NEXT_PUBLIC_API_BASE_URL,
    extraConnectSrc: process.env.NEXT_PUBLIC_CSP_CONNECT_SRC,
  });
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  // Only the public marketing pages belong in search results; the signed-in app never does.
  if (!PUBLIC_PATHS.has(request.nextUrl.pathname)) response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return response;
}

export const config = {
  matcher: [
    {
      source: '/((?!api|_next/static|_next/image|.*\\..*).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
