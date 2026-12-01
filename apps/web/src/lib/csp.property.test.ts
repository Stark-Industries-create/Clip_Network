import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { buildContentSecurityPolicy } from './csp';

/** The page policy must hold for whatever the deployment sets as the API base and extra origins. */
describe('page Content-Security-Policy, for any configuration', () => {
  const origin = fc.oneof(fc.webUrl(), fc.string(), fc.constantFrom('https://x; script-src *', "'unsafe-inline'", 'https://a, https://b'));
  it('keeps one of each directive, a nonce, and never inline or eval for scripts outside development', () => {
    fc.assert(fc.property(fc.base64String({ minLength: 4, maxLength: 64 }), fc.option(origin), fc.array(origin, { maxLength: 4 }), (nonce, api, extra) => {
      const policy = buildContentSecurityPolicy({ nonce, isDev: false, apiBaseUrl: api ?? undefined, extraConnectSrc: extra.join(' ') });
      const directives = policy.split('; ').map((part) => part.split(' ')[0]);
      expect(new Set(directives).size).toBe(directives.length);
      const scripts = policy.split('; ').find((part) => part.startsWith('script-src '))!;
      expect(scripts).toContain(`'nonce-${nonce}'`);
      expect(scripts).not.toContain("'unsafe-inline'");
      expect(scripts).not.toContain("'unsafe-eval'");
      // Configured origins only ever add sources; they cannot open scripts or framing.
      expect(policy).toContain("frame-ancestors 'none'");
      expect(policy).toContain("object-src 'none'");
    }), { numRuns: 500 });
  });
});
