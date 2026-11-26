import { API_BASE } from '@/lib/saas-types';

const reported = new Set<string>();

/**
 * Sends a page crash to the API, which removes personal data and forwards it to error monitoring when that
 * is set up. Only the page path is sent (no query string), never form contents or the signed-in token.
 * Best effort: a failure here is ignored, and the same crash is sent once per page load.
 */
export function reportClientError(error: Error & { digest?: string }) {
  try {
    const key = `${error.name}:${error.message}:${error.digest ?? ''}`;
    if (reported.has(key)) return;
    reported.add(key);
    void fetch(`${API_BASE}/api/v1/client-errors`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: (error.name || 'Error').slice(0, 100),
        message: (error.message || 'No message').slice(0, 1000),
        ...(error.stack ? { stack: error.stack.slice(0, 8000) } : {}),
        path: window.location.pathname.slice(0, 300),
        ...(error.digest ? { digest: error.digest.slice(0, 100) } : {}),
      }),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Reporting must never break the error page.
  }
}
