import { getDirectConfig, readDirectCredential, type DirectCredential } from './direct-social.js';

/**
 * Revoking a social account's sign-in at the platform when it is disconnected or its workspace is deleted.
 *
 * - YouTube (Google), TikTok and X have revoke endpoints; the refresh token is revoked too where there is one.
 * - Instagram's login API has no revoke endpoint, and for Facebook we hold a Page token, which cannot be
 *   revoked on its own. For those the stored token is deleted here and the person is told to remove the app
 *   in that platform's settings. Nothing claims a revocation that did not happen.
 */
export type RevokeOutcome = 'REVOKED' | 'NOT_SUPPORTED' | 'FAILED' | 'NO_TOKEN';

export const REVOKE_HELP: Partial<Record<DirectCredential['provider'], string>> = {
  instagram: 'Instagram does not let apps withdraw their own access. Remove Clip Network under Instagram > Settings > Website permissions > Apps and websites.',
  facebook: 'Facebook does not let apps withdraw Page access on their own. Remove Clip Network under Facebook > Settings > Business integrations.',
};

async function post(fetcher: typeof fetch, url: string, body: Record<string, string>, headers: Record<string, string> = {}) {
  const res = await fetcher(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(body).toString(),
  });
  return res.ok;
}

export async function revokeDirectCredential(credential: DirectCredential, fetcher: typeof fetch = fetch): Promise<RevokeOutcome> {
  try {
    switch (credential.provider) {
      case 'youtube':
        // Revoking either Google token ends the whole grant; the refresh token lasts longer, so use it.
        return await post(fetcher, 'https://oauth2.googleapis.com/revoke', { token: credential.refreshToken || credential.accessToken })
          ? 'REVOKED' : 'FAILED';
      case 'tiktok': {
        const config = getDirectConfig('tiktok');
        if (!config) return 'FAILED';
        return await post(fetcher, 'https://open.tiktokapis.com/v2/oauth/revoke/', {
          client_key: config.clientId, client_secret: config.secret, token: credential.accessToken,
        }) ? 'REVOKED' : 'FAILED';
      }
      case 'x': {
        const config = getDirectConfig('x');
        if (!config) return 'FAILED';
        const auth = { Authorization: `Basic ${Buffer.from(`${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.secret)}`).toString('base64')}` };
        let ok = true;
        for (const [token, hint] of [[credential.refreshToken, 'refresh_token'], [credential.accessToken, 'access_token']] as const) {
          if (token) ok = await post(fetcher, 'https://api.x.com/2/oauth2/revoke', { token, token_type_hint: hint }, auth) && ok;
        }
        return ok ? 'REVOKED' : 'FAILED';
      }
      default:
        return 'NOT_SUPPORTED';
    }
  } catch {
    return 'FAILED';
  }
}

/** Revokes a stored (encrypted) social sign-in. Accounts linked through a publishing partner hold no token here. */
export async function revokeStoredToken(encrypted: string | null, fetcher: typeof fetch = fetch): Promise<{ outcome: RevokeOutcome; provider: DirectCredential['provider'] | null }> {
  let credential: DirectCredential | null = null;
  try {
    credential = readDirectCredential(encrypted);
  } catch {
    return { outcome: 'FAILED', provider: null };
  }
  if (!credential) return { outcome: 'NO_TOKEN', provider: null };
  return { outcome: await revokeDirectCredential(credential, fetcher), provider: credential.provider };
}
