import { NextResponse, type NextRequest } from 'next/server';
import { buildContentSecurityPolicy } from '@/lib/csp';
import { hostSplit, isSitePath } from '@/lib/hosts';

/**
 * A fresh CSP nonce for every page. Next.js reads the policy from the request header and puts the nonce on
 * the scripts it renders; the same policy goes back on the response. Static files (paths with a dot,
 * /_next/static) and prefetches skip this: they are not documents, so they carry no policy.
 */
const PUBLIC_PATHS = new Set(['/', '/product', '/features', '/pricing', '/docs', '/register', '/terms', '/privacy', '/refunds']);

/** Social card images (the site's own and each page's, e.g. /guides/x/opengraph-image) render on either host. */
const BOTH_HOSTS = /(?:^|\/)(?:opengraph-image|twitter-image|icon|apple-icon)(?:[/-]|$)/;

/**
 * Public pages live on the site host, everything else on the app host (lib/hosts.ts). A request on the wrong
 * one is sent to the right one; the app host's own root opens the workspace. Requests on any other host
 * (the container health check on 127.0.0.1) are left alone.
 */
function wrongHostRedirect(request: NextRequest): NextResponse | null {
  const split = hostSplit();
  if (!split) return null;
  const { pathname, search } = request.nextUrl;
  if (BOTH_HOSTS.test(pathname)) return null;
  const host = (request.headers.get('host') ?? '').toLowerCase();
  if (host === new URL(split.site).host && !isSitePath(pathname)) {
    return NextResponse.redirect(`${split.app}${pathname}${search}`, 308);
  }
  if (host === new URL(split.app).host && isSitePath(pathname)) {
    return pathname === '/'
      ? NextResponse.redirect(`${split.app}/dashboard`, 307)
      : NextResponse.redirect(`${split.site}${pathname}${search}`, 308);
  }
  return null;
}

export function middleware(request: NextRequest) {
  const redirect = wrongHostRedirect(request);
  if (redirect) return redirect;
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
  const path = request.nextUrl.pathname;
  if (!PUBLIC_PATHS.has(path) && !isSitePath(path)) response.headers.set('X-Robots-Tag', 'noindex, nofollow');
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
