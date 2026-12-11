import { describe, expect, it } from 'vitest';
import { cleanPath, parseAttributionCookie } from './signup-attribution.js';

const cookie = (value: unknown) => `other=1; cn_src=${encodeURIComponent(JSON.stringify(value))}; last=2`;

describe('parseAttributionCookie', () => {
  it('reads the page, referrer, utm values and invite code', () => {
    expect(parseAttributionCookie(cookie({ p: '/guides/x?y=1', r: 'Google.com', u: { source: 'reddit', medium: 'post', bad: 'x' }, i: 'abcd2345' }))).toEqual({
      signupSource: '/guides/x',
      signupReferrer: 'google.com',
      signupUtm: JSON.stringify({ source: 'reddit', medium: 'post' }),
      signupInvite: 'ABCD2345',
    });
  });

  it('drops values that are not what they claim to be', () => {
    expect(parseAttributionCookie(cookie({ p: 'https://evil.example/', r: 'a b<c>', i: 'x-y' }))).toEqual({
      signupSource: null, signupReferrer: null, signupUtm: null, signupInvite: null,
    });
    expect(parseAttributionCookie('cn_src=%7Bnot-json')).toEqual({ signupSource: null, signupReferrer: null, signupUtm: null, signupInvite: null });
    expect(parseAttributionCookie(undefined).signupSource).toBeNull();
  });

  it('keeps only site paths', () => {
    expect(cleanPath('//evil.example')).toBeNull();
    expect(cleanPath('/pricing/')).toBe('/pricing');
    expect(cleanPath('/')).toBe('/');
  });
});
