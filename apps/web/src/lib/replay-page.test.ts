import { describe, expect, it } from 'vitest';
import { approvedAhead, barHasMain, belongsOnVideoPage, clipArrived, forYou, moreComing, nextLabel, offersOf, originalSrc, over, waitFor, type ReplayClip, type ReplayStatus } from './replay-page';
import { flowState, queueOf, type VideoPost } from './video-flow';

const post = (status: string, scheduledFor: string | null = null): VideoPost =>
  ({ id: status, platform: 'TIKTOK', status, errorMessage: null, scheduledFor, accountHandle: '@a' });
const clip = (id: string, more: Partial<ReplayClip> = {}): ReplayClip => ({
  id, title: id, startSec: 0, endSec: 30, durationSec: 30, qualityIssue: null, outputFormat: null, thumbnailUrl: null, hasVideo: true,
  createdAt: '2026-01-01T00:00:00Z', finalCheck: false, executionStatus: 'COMPLETED', approvalStatus: 'AWAITING_APPROVAL', archivedAt: null,
  compliancePassed: true, publishPosts: [], score: 80, excerpt: '', errorMessage: null, ...more,
});
const status = (video: Partial<ReplayStatus['video']> = {}, more: Partial<ReplayStatus> = {}): ReplayStatus => ({
  video: { id: 'v', title: 'v', thumbnailUrl: null, videoUrl: 'https://twitch.tv/videos/1', durationSec: 3600, detectionStatus: 'DETECTED',
    analysisProgress: null, automationError: null, planHold: null, segment: null, ...video },
  creator: { id: 'c', displayName: 'C', platform: 'TWITCH', channelUrl: '', watchNewRecordings: false },
  clips: [], firstReadyClipId: null, momentsCount: 0, stoppedClips: 0, embed: null, draftMoments: [], ...more,
});
const UPLOAD = { creator: { id: 'c', displayName: 'C', platform: 'UPLOAD', channelUrl: '', watchNewRecordings: false } };
const APPROVED = { approvalStatus: 'APPROVED' };
const QUEUED = clip('q', { executionStatus: 'QUEUED', hasVideo: false });

describe('waiting for the first clip', () => {
  it('follows the steps while the recording is worked on', () => {
    for (const s of [status(), status({ analysisProgress: 0.4 }), status({ detectionStatus: 'PROCESSING' }, { clips: [QUEUED] })]) {
      expect(waitFor(s)).toMatchObject({ stuck: false, steps: true, way: null });
    }
  });

  it('never calls a recording nobody asked for "in line"', () => {
    expect(waitFor(status({ waitsForRequest: true }))).toMatchObject({ stuck: true, way: 'find' });
    expect(waitFor(status({ detectionStatus: 'SKIPPED' }))).toMatchObject({ stuck: true, way: 'find' });
    expect(waitFor(status({ detectionStatus: 'SKIPPED', automationError: 'Skipped. Use "Find moments" to clip it.' }, UPLOAD))).toMatchObject({ stuck: true, way: 'find' });
  });

  it('asks for the video again when an upload or import failed', () => {
    expect(waitFor(status({ detectionStatus: 'SKIPPED', automationError: 'The video could not be imported.' }, UPLOAD))).toMatchObject({ stuck: true, way: 'new-video' });
    expect(waitFor(status({ detectionStatus: 'SKIPPED', automationError: 'Uploading…' }, UPLOAD))).toMatchObject({ stuck: true, way: 'new-video' });
    expect(waitFor(status({ detectionStatus: 'SKIPPED', automationError: 'Importing from the link…' }, UPLOAD))).toMatchObject({ stuck: false, steps: false });
  });

  it('asks for an upgrade under a plan limit, but not while clips made before it still render', () => {
    const held = { detectionStatus: 'SKIPPED', planHold: 'CLIP_QUOTA', automationError: 'The monthly clip limit is used up.' };
    expect(waitFor(status(held))).toMatchObject({ stuck: true, way: 'upgrade', label: 'The monthly clip limit is used up.' });
    expect(waitFor(status(held, { clips: [QUEUED] }))).toMatchObject({ stuck: false, steps: true });
  });

  it('tells a live broadcast and an end without clips in words', () => {
    expect(waitFor(status({ detectionStatus: 'LIVE', liveClipping: true, liveCoveredSec: 6000 }))).toMatchObject({ steps: false, stuck: false, label: 'Clipping live. Watched up to 1:40:00, 0 clips so far.' });
    expect(waitFor(status({ detectionStatus: 'CLIPPED' }))).toMatchObject({ stuck: true, way: 'new-video' });
    expect(waitFor(status({ detectionStatus: 'MOMENTS_READY' })).label).toBe('No moments were found in this recording.');
  });

  it('ends when a clip can be watched or went wrong', () => {
    expect(clipArrived([QUEUED])).toBe(false);
    expect(clipArrived([QUEUED, clip('a')])).toBe(true);
    expect(clipArrived([clip('a', { executionStatus: 'FAILED' })])).toBe(true);
    // One that failed does not end the wait for the ones still being made.
    expect(clipArrived([clip('a', { executionStatus: 'FAILED' }), QUEUED])).toBe(false);
  });

  it('keeps a recording here while its plan holds clips back, with the way to make them', () => {
    const held = status({ detectionStatus: 'CLIPPED', planHold: 'MORE_MOMENTS' }, { stoppedClips: 2 });
    expect(belongsOnVideoPage(held)).toBe(false);
    expect(waitFor(held)).toMatchObject({ stuck: true, way: 'more' });
  });

  it('belongs on the video page only without clips here', () => {
    expect(belongsOnVideoPage(status({}, { momentsCount: 3 }))).toBe(true);
    expect(belongsOnVideoPage(status({}, { stoppedClips: 1 }))).toBe(true);
    expect(belongsOnVideoPage(status({}, { momentsCount: 3, clips: [clip('a')] }))).toBe(false);
    expect(belongsOnVideoPage(status())).toBe(false);
  });
});

describe('a recording with clips', () => {
  it('puts every clip in exactly one place and keeps the best first', () => {
    const clips = [
      clip('review'), QUEUED, clip('posted', { ...APPROVED, publishPosts: [post('PUBLISHED_LIVE')] }), clip('failed', { executionStatus: 'FAILED' }),
      clip('half', { ...APPROVED, publishPosts: [post('FAILED'), post('SCHEDULED')] }), clip('rejected', { approvalStatus: 'REJECTED' }), clip('ready', APPROVED),
    ];
    expect(forYou(clips).map((c) => c.id)).toEqual(['review', 'failed', 'ready']);
    expect(over(clips).map((c) => c.id)).toEqual(['posted', 'rejected']);
    expect([...forYou(clips), ...over(clips), ...queueOf(clips)].map((c) => c.id).sort()).toEqual(clips.map((c) => c.id).sort());
  });

  it('shows an approved clip as going out, or set for its time', () => {
    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(flowState(approvedAhead(clip('a', { publishPosts: [post('AWAITING_APPROVAL')] }), now))).toBe('posting');
    expect(flowState(approvedAhead(clip('a', { publishPosts: [post('AWAITING_APPROVAL', '2026-01-02T00:00:00Z')] }), now))).toBe('scheduled');
  });

  it('knows when the bar has no main action, so an offer can be it', () => {
    const all = { canReview: true, canSchedule: true, hasNext: false };
    const posted = clip('a', { ...APPROVED, publishPosts: [post('PUBLISHED_LIVE')] });
    expect(barHasMain(clip('a'), all)).toBe(true);
    expect(barHasMain(clip('a'), { canReview: false, canSchedule: false, hasNext: true })).toBe(false);
    expect(barHasMain(posted, all)).toBe(false);
    expect(barHasMain(posted, { ...all, hasNext: true })).toBe(true);
    expect(barHasMain(clip('a', { executionStatus: 'FAILED' }), all)).toBe(true);
  });

  it('offers what is left, and another video only when nothing is', () => {
    expect(offersOf(status({ planHold: 'MORE_MOMENTS' }), true)).toEqual(['more', 'watch']);
    expect(offersOf(status({ planHold: 'CLIP_QUOTA' }, { momentsCount: 2 }), true)).toEqual(['pick', 'upgrade', 'watch']);
    expect(offersOf(status({}, UPLOAD), true)).toEqual(['another']);
    expect(offersOf(status(), false)).toEqual([]);
  });

  it('offers the next hour of a long video, also when the first had no moment', () => {
    const nextStretch = { startSec: 3600, endSec: 18000, runSec: 3600 };
    expect(offersOf(status({ detectionStatus: 'CLIPPED', nextStretch }), true)).toEqual(['next', 'watch']);
    expect(waitFor(status({ detectionStatus: 'SKIPPED', automationError: 'No moment strong enough to clip was found in this video.', nextStretch })))
      .toMatchObject({ stuck: true, way: 'next' });
    expect(nextLabel(nextStretch)).toBe('Clip the next hour');
    expect(nextLabel({ ...nextStretch, startSec: 14400 })).toBe('Clip the rest');
  });

  it('counts the parts of a long stream', () => {
    const parts = { done: 1, total: 5 };
    expect(waitFor(status({ analysisProgress: 0.2, parts })).label).toContain('part 2 of 5');
    expect(moreComing(status({ parts }))).toContain('part 2 of 5');
  });

  it('says when more clips still come', () => {
    expect(moreComing(status())).toContain('more clips');
    expect(moreComing(status({ detectionStatus: 'CLIPPED' }))).toBeNull();
    expect(moreComing(status({ detectionStatus: 'PROCESSING', planHold: 'MORE_MOMENTS' }))).toBeNull();
  });

  it('plays the original only where the platform allows it', () => {
    const at = { startSec: 3725.4, endSec: 3760.2, host: 'x.io', autoplay: false };
    expect(originalSrc({ kind: 'YOUTUBE', id: 'a' }, at)).toContain('start=3725&end=3761');
    expect(originalSrc({ kind: 'TWITCH', id: '1' }, at)).toContain('time=1h2m5s');
    expect(originalSrc({ kind: 'TWITCH', id: '1' }, { ...at, host: '' })).toBeNull();
    expect(originalSrc(null, at)).toBeNull();
  });
});
