import { describe, expect, it } from 'vitest';
import {
  appendRows, canFindMoments, canSkip, firstTab, liveFirst, mergeRows, recordingLine, tabFrom, tabOf, waitingForReview, type ProgressRecording,
} from './recording-progress';

const NOW = new Date('2026-12-17T10:00:00Z').getTime();
const rec = (over: Partial<ProgressRecording>): ProgressRecording => ({ id: 'a', detectionStatus: 'DETECTED', ...over });
const checking = { analysisStartedAt: '2026-12-17T09:50:00Z', nextAutomationAttemptAt: '2026-12-17T10:20:00Z' };
const text = (over: Partial<ProgressRecording>) => recordingLine(rec(over), { now: NOW }).text;

describe('recordingLine', () => {
  it('counts finished clips while clips are being made', () => {
    expect(recordingLine(rec({ detectionStatus: 'PROCESSING', clips: [
      { executionStatus: 'COMPLETED' }, { executionStatus: 'RUNNING' }, { executionStatus: 'QUEUED' }, { executionStatus: 'COMPLETED' },
    ] }))).toEqual({ text: '2 of 4 clips ready', tone: 'quiet', share: 0.5 });
  });

  it('puts moments to pick before anything else', () => {
    expect(recordingLine(rec({ detectionStatus: 'MOMENTS_READY', momentsCount: 12 }))).toEqual({ text: '12 moments ready to pick', tone: 'ready', share: null });
    expect(text({ detectionStatus: 'PROCESSING', momentsCount: 3, clips: [{ executionStatus: 'RUNNING' }] })).toBe('3 moments left, 0 of 1 clips ready');
    expect(text({ detectionStatus: 'LIVE', momentsCount: 2 })).toBe('2 moments ready to pick, still live');
  });

  it('says moments are being found only while a check really runs, with the measured share', () => {
    expect(recordingLine(rec({ ...checking, analysisProgress: 0.42 }), { now: NOW })).toEqual({ text: 'Finding moments, 42% checked', tone: 'quiet', share: 0.42 });
    expect(recordingLine(rec(checking), { now: NOW }).share).toBeNull();
    expect(text({})).toBe('Waiting its turn');
    // Its time ran out: it waits for the next try.
    expect(text({ ...checking, nextAutomationAttemptAt: '2026-12-17T09:59:00Z' })).toBe('Waiting its turn');
    expect(text({ automationError: 'Waiting for YouTube captions.' })).toBe('Waiting for YouTube captions.');
  });

  it('says how far live clipping got', () => {
    expect(text({ detectionStatus: 'LIVE' })).toBe('Live now. Clipping starts when the stream ends.');
    expect(text({ detectionStatus: 'LIVE', liveClipping: true, liveCoveredSec: 0 })).toBe('Clipping live. No clips yet.');
    expect(text({ detectionStatus: 'LIVE', liveClipping: true, liveCoveredSec: 6000, clips: [{}] })).toBe('Clipping live: first 1 h 40 min checked, 1 clip so far');
  });

  it('says why nothing was clipped', () => {
    expect(recordingLine(rec({ detectionStatus: 'SKIPPED', planHold: 'RECORDING_LENGTH' })).tone).toBe('held');
    expect(text({ detectionStatus: 'SKIPPED', automationError: 'Skipped. Use "Find moments" to clip it.' })).toBe('Skipped');
    expect(text({ detectionStatus: 'SKIPPED' })).toContain('already on the channel');
    expect(recordingLine(rec({}), { creatorPaused: true }).text).toContain('off for this creator');
  });
});

describe('what can be done with a recording', () => {
  it('skips one that waits or is held, never one being worked on', () => {
    expect(canSkip(rec({}), NOW)).toBe(true);
    expect(canSkip(rec({ detectionStatus: 'LIVE' }), NOW)).toBe(true);
    expect(canSkip(rec({ detectionStatus: 'SKIPPED', planHold: 'ANALYSIS_HOURS' }), NOW)).toBe(true);
    expect(canSkip(rec({ detectionStatus: 'LIVE', liveClipping: true, planHold: 'ANALYSIS_HOURS' }), NOW)).toBe(true);
    expect(canSkip(rec(checking), NOW)).toBe(false);
    expect(canSkip(rec({ detectionStatus: 'LIVE', liveClipping: true }), NOW)).toBe(false);
    expect(canSkip(rec({ detectionStatus: 'PROCESSING' }), NOW)).toBe(false);
    expect(canSkip(rec({ detectionStatus: 'SKIPPED' }), NOW)).toBe(false);
    expect(canSkip(rec({ momentsCount: 2 }), NOW)).toBe(false);
  });

  it('finds moments only in one that was left out', () => {
    expect(canFindMoments(rec({ detectionStatus: 'SKIPPED' }))).toBe(true);
    expect(canFindMoments(rec({ detectionStatus: 'SKIPPED', planHold: 'CLIP_QUOTA' }))).toBe(false);
    expect(canFindMoments(rec({ detectionStatus: 'SKIPPED', clips: [{}] }))).toBe(false);
    expect(canFindMoments(rec({}))).toBe(false);
  });

  it('finds moments in a finished one while automatic clipping is off, once', () => {
    const off = { creatorPaused: true, now: NOW };
    expect(canFindMoments(rec({}), off)).toBe(true);
    expect(recordingLine(rec({}), off).text).toBe('Not started. Automatic clipping is off for this creator.');
    // A broadcast has to end first, and one being checked or already clipped needs nothing.
    expect(canFindMoments(rec({ detectionStatus: 'LIVE' }), off)).toBe(false);
    expect(canFindMoments(rec({ detectionStatus: 'FINALIZING' }), off)).toBe(false);
    expect(canFindMoments(rec(checking), off)).toBe(false);
    expect(canFindMoments(rec({ clips: [{}] }), off)).toBe(false);
    // Asked for: it waits its turn like any other.
    const asked = rec({ requestedAt: '2026-12-17T09:59:00Z' });
    expect(canFindMoments(asked, off)).toBe(false);
    expect(recordingLine(asked, off).text).toBe('Waiting its turn');
  });

  it('counts only finished clips that nobody decided on', () => {
    expect(waitingForReview(rec({ clips: [
      { executionStatus: 'COMPLETED', approvalStatus: 'AWAITING_APPROVAL' }, { executionStatus: 'COMPLETED', approvalStatus: 'NEEDS_REVIEW' },
      { executionStatus: 'RUNNING', approvalStatus: 'AWAITING_APPROVAL' }, { executionStatus: 'COMPLETED', approvalStatus: 'APPROVED' },
    ] }))).toBe(2);
  });
});

describe('tabs', () => {
  it('opens on the first that has something', () => {
    expect(firstTab({ pick: 0, working: 2, done: 9 })).toBe('working');
    expect(firstTab({ pick: 0, working: 0, done: 0 })).toBe('pick');
    expect(tabFrom('done')).toBe('done');
    expect(tabFrom('else')).toBeNull();
  });
  it('follows the moments, then the status', () => {
    expect(tabOf(rec({ detectionStatus: 'CLIPPED', momentsCount: 1 }))).toBe('pick');
    expect(tabOf(rec({ detectionStatus: 'PROCESSING' }))).toBe('working');
    expect(tabOf(rec({ detectionStatus: 'SKIPPED' }))).toBe('done');
  });
});

describe('the list', () => {
  it('keeps a row that was acted on here, and drops the others the server no longer lists', () => {
    const shown = [{ id: '1' }, { id: '2', moved: 'Skipped' }, { id: '3' }];
    expect(mergeRows(shown, [{ id: '1' }, { id: '4' }]).map((r) => r.id)).toEqual(['1', '2', '4']);
    // Back in this tab: the server's row replaces it.
    expect(mergeRows(shown, [{ id: '2' }])).toEqual([{ id: '2' }]);
  });
  it('adds a page without repeating a row', () => {
    expect(appendRows([{ id: '1' }, { id: '2' }], [{ id: '2' }, { id: '3' }]).map((r) => r.id)).toEqual(['1', '2', '3']);
  });
  it('shows live broadcasts first', () => {
    const rows = [rec({ id: '1' }), rec({ id: '2', detectionStatus: 'LIVE' }), { ...rec({ id: '3', detectionStatus: 'SKIPPED' }), wasLive: true }];
    expect(liveFirst(rows).map((r) => r.id)).toEqual(['2', '3', '1']);
  });
});
