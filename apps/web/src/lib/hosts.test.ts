import { afterEach, describe, expect, it, vi } from 'vitest';
import { appHref, hostSplit, hrefFor, isSitePath, siteHref } from './hosts';

afterEach(() => vi.unstubAllEnvs());

describe('hosts', () => {
  it('keeps everything on one host when the site URL is missing or the same as the app URL', () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', '');
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.com');
    expect(hostSplit()).toBeNull();
    expect(appHref('/login')).toBe('/login');
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://app.example.com/');
    expect(hostSplit()).toBeNull();
    expect(hrefFor('/pricing')).toBe('/pricing');
  });

  it('sends public pages to the site host and app pages to the app host', () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://example.com');
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.com');
    expect(hostSplit()).toEqual({ site: 'https://example.com', app: 'https://app.example.com' });
    expect(siteHref('/#features')).toBe('https://example.com/#features');
    expect(hrefFor('/')).toBe('https://example.com/');
    expect(hrefFor('/docs#api-reference')).toBe('https://example.com/docs#api-reference');
    expect(hrefFor('/register?plan=pro')).toBe('https://app.example.com/register?plan=pro');
    expect(hrefFor('/dashboard')).toBe('https://app.example.com/dashboard');
  });

  it('classifies paths', () => {
    expect(isSitePath('/pricing')).toBe(true);
    expect(isSitePath('/pricing/')).toBe(true);
    expect(isSitePath('/')).toBe(true);
    expect(isSitePath('/register')).toBe(false);
    expect(isSitePath('/settings/billing')).toBe(false);
  });
});
