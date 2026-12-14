import { describe, expect, it } from 'vitest';
import { NO_POSTABLE_ACCOUNT } from '../integrations/direct-social-routes.js';

describe('connect errors when a sign-in finds nothing to post to', () => {
  it('tells a YouTube user their Google account has no channel', () => {
    expect(NO_POSTABLE_ACCOUNT.youtube).toMatch(/no YouTube channel/);
    expect(NO_POSTABLE_ACCOUNT.youtube).toMatch(/Create a channel/);
  });

  it('names the platform and the fix for every provider', () => {
    for (const message of Object.values(NO_POSTABLE_ACCOUNT)) {
      expect(message).toMatch(/connect again\.$/);
    }
    expect(NO_POSTABLE_ACCOUNT.facebook).toMatch(/Facebook Page/);
    expect(NO_POSTABLE_ACCOUNT.instagram).toMatch(/business or creator/);
  });
});
