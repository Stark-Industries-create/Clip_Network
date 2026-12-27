import { describe, expect, it } from 'vitest';
import { destinationFor, medianMinutes, warnRepeats, type DestinationInput } from '../engines/distribution/destinations.js';
import { sameMoment } from '../engines/distribution/repeat-posts.js';
import { estimateClipping } from '../engines/editing/clip-estimate.js';

const input = (over: Partial<DestinationInput> = {}): DestinationInput => ({
  clip: { compliancePassed: true, complianceScore: 90, durationSec: 30, outputFormat: 'VERTICAL_9_16' },
  route: { minComplianceScore: 75 },
  account: { id: 'a1', platform: 'TIKTOK', accountHandle: '@shop', status: 'CONNECTED' },
  post: null,
  allowed: null,
  ...over,
});

describe('Review surface: where a clip can post', () => {
  it('can post when every check the publishing step makes passes', () => {
    expect(destinationFor(input())).toMatchObject({ state: 'CAN_POST', reason: null, warning: null, platformName: 'TikTok', handle: '@shop' });
  });

  it('says why a destination is blocked, with every reason that applies', () => {
    const blocked = destinationFor(input({
      clip: { compliancePassed: true, complianceScore: 60, durationSec: 200, outputFormat: 'VERTICAL_9_16' },
      account: { id: 'a1', platform: 'YOUTUBE_SHORTS', accountHandle: '@shop', status: 'NEEDS_RECONNECT' },
      allowed: new Set(['TIKTOK']),
    }));
    expect(blocked.state).toBe('BLOCKED');
    expect(blocked.reason).toContain('below this account\'s minimum of 75');
    expect(blocked.reason).toContain('Sign in to YouTube Shorts again');
    expect(blocked.reason).toContain('keeps this creator\'s clips off YouTube Shorts');
    expect(blocked.reason).toContain('up to 180 seconds');
    expect(destinationFor(input({ clip: { compliancePassed: false, complianceScore: 90, durationSec: 30, outputFormat: 'VERTICAL_9_16' } })).reason)
      .toContain('failed the creator\'s rules check');
  });

  it('reports posts already made, scheduled or failed, and warns about wide video on short-form platforms', () => {
    expect(destinationFor(input({ post: { status: 'PUBLISHED_LIVE', errorMessage: null } })).state).toBe('POSTED');
    expect(destinationFor(input({ post: { status: 'SCHEDULED', errorMessage: null } })).state).toBe('SCHEDULED');
    expect(destinationFor(input({ post: { status: 'FAILED', errorMessage: 'Token expired' } }))).toMatchObject({ state: 'FAILED', reason: 'Token expired' });
    // A waiting post row is still judged by the checks.
    expect(destinationFor(input({ post: { status: 'AWAITING_APPROVAL', errorMessage: null } })).state).toBe('CAN_POST');
    const wide = { compliancePassed: true, complianceScore: 90, durationSec: 30, outputFormat: 'LANDSCAPE_16_9' };
    expect(destinationFor(input({ clip: wide })).warning).toContain('Wide 16:9 video');
    expect(destinationFor(input({ clip: wide, account: { id: 'a2', platform: 'X', accountHandle: '@x', status: 'CONNECTED' } })).warning).toBeNull();
  });

  it('takes the median of each step\'s minutes', () => {
    expect(medianMinutes([])).toBeNull();
    expect(medianMinutes([9, 1, 5])).toBe(5);
    expect(medianMinutes([1, 2, 3, 10])).toBe(2.5);
  });
});

describe('Review surface: what clipping a recording uses', () => {
  const plan = { monthlyAnalysisHours: 5, maxRecordingHours: 2, maxRunHours: null };
  const base = { videoId: 'v1', title: 'Stream', alreadyCharged: false, plan, analysisSecondsUsed: 3600, clipsUsed: 3, clipLimit: 30 };

  it('shows the hours it uses and what is left', () => {
    expect(estimateClipping({ ...base, durationSec: 5400 })).toMatchObject({
      verdict: 'OK', hoursNeeded: 1.5, hoursLeft: 4, clipsLeft: 27, message: 'Uses about 1.5 of the 4 analysis hours left this month.',
    });
  });

  it('matches the limits the worker applies', () => {
    expect(estimateClipping({ ...base, durationSec: 3 * 3600 }).verdict).toBe('TOO_LONG');
    expect(estimateClipping({ ...base, durationSec: 5400, analysisSecondsUsed: 4 * 3600 }).verdict).toBe('NOT_ENOUGH_HOURS');
    expect(estimateClipping({ ...base, durationSec: 5400, clipsUsed: 30 }).verdict).toBe('NO_CLIPS_LEFT');
    expect(estimateClipping({ ...base, durationSec: 0 })).toMatchObject({ verdict: 'UNKNOWN_LENGTH', durationSec: null, hoursNeeded: null });
    // Already paid for: no more hours, even when the month's hours are gone.
    expect(estimateClipping({ ...base, durationSec: 5400, alreadyCharged: true, analysisSecondsUsed: 5 * 3600 }))
      .toMatchObject({ verdict: 'OK', hoursNeeded: 0 });
  });
});

describe('The same clip on several accounts of one platform', () => {
  const youtube = (id: string) => destinationFor(input({ account: { id, platform: 'YOUTUBE_SHORTS', accountHandle: `@${id}`, status: 'CONNECTED' } }));

  it('warns on every account after the first, and never across platforms', () => {
    const [first, second, tiktok] = warnRepeats([youtube('a'), youtube('b'), destinationFor(input())], []);
    expect(first!.warning ?? '').not.toContain('same clip');
    expect(second!.warning).toContain('The same clip also goes to @a.');
    expect(tiktok!.warning).toBeNull();
  });

  it('warns when another account already has it', () => {
    const [only] = warnRepeats([youtube('a')], [{ socialAccountId: 'z', platform: 'YOUTUBE_SHORTS', handle: '@z', live: true }]);
    expect(only!.warning).toContain('already on @z');
    const [own] = warnRepeats([youtube('a')], [{ socialAccountId: 'a', platform: 'YOUTUBE_SHORTS', handle: '@a', live: true }]);
    expect(own!.warning ?? '').not.toContain('same clip');
  });

  it('knows the same moment cut twice', () => {
    expect(sameMoment({ startSec: 10, endSec: 40 }, { startSec: 12, endSec: 45 })).toBe(true);
    expect(sameMoment({ startSec: 10, endSec: 40 }, { startSec: 35, endSec: 65 })).toBe(false);
  });
});
