import { describe, expect, it } from 'vitest';
import type { ClipListItem } from '@/lib/saas-types';
import type { ClipDestinations } from '@/components/clips/ReviewCard';
import {
  ARM_GUARD_MS, KEY_ROWS, RULER_SLOTS, atHandle, brandOf, bulkLabels, hasProblem, plateText, primaryAction,
  approveLabel, problemLines, rulerSlots, slotClass, splitDestinations,
} from './review-ui';

const clip = (over: Partial<ClipListItem> = {}): ClipListItem => ({
  id: 'c1', title: 'A clip', durationSec: 30, executionStatus: 'COMPLETED', approvalStatus: 'PENDING',
  compliancePassed: true, complianceScore: 92, createdAt: '2026-12-01T00:00:00Z',
  ...over,
} as ClipListItem);

const dest = (rows: Partial<ClipDestinations['destinations'][number]>[]): ClipDestinations => ({
  clipId: 'c1',
  destinations: rows.map((r, i) => ({
    socialAccountId: `a${i}`, platform: 'TIKTOK', platformName: 'TikTok', handle: 'maker', state: 'CAN_POST', reason: null, warning: null, ...r,
  })),
  canPost: rows.filter((r) => (r.state ?? 'CAN_POST') === 'CAN_POST').length,
  total: rows.length,
  readyAt: null, approvedAt: null, firstPostedAt: null,
});

describe('primaryAction', () => {
  it('approves a finished clip that passed its checks', () => {
    expect(primaryAction(clip(), true)).toBe('approve');
    expect(primaryAction(clip(), false)).toBe('approve');
  });
  it('offers the automatic fix only to editors when checks failed', () => {
    expect(primaryAction(clip({ compliancePassed: false }), true)).toBe('fix');
    expect(primaryAction(clip({ compliancePassed: false }), false)).toBeNull();
  });
  it('has no primary for a clip still being made, because the server refuses the approval', () => {
    expect(primaryAction(clip({ executionStatus: 'PROCESSING' as ClipListItem['executionStatus'] }), true)).toBeNull();
  });
});

describe('problemLines', () => {
  it('is empty when all is well, so the brand check score is hidden on passing clips', () => {
    expect(problemLines(clip())).toEqual([]);
  });
  it('lists the problems in reading order with plain words', () => {
    const lines = problemLines(clip({
      qualityIssue: 'Audio is quiet', compliancePassed: false, complianceScore: 41,
      approvalStatus: 'NEEDS_REVIEW', executionStatus: 'PROCESSING' as ClipListItem['executionStatus'],
    }));
    expect(lines.map((l) => l.text)).toEqual([
      'Audio is quiet',
      'Brand check failed (41/100).',
      'Still being made',
    ]);
    expect(lines[1]?.seeWhy).toBe(true);
  });
  it('says a clip was flagged only when no other line gives the reason', () => {
    expect(problemLines(clip({ approvalStatus: 'NEEDS_REVIEW' })).map((l) => l.text)).toEqual(['Flagged for a second look']);
  });
});

describe('PostsTo helpers', () => {
  it('maps platform codes to their marks and leaves unknown ones without a mark', () => {
    expect(brandOf('TIKTOK')).toBe('tiktok');
    expect(brandOf('YOUTUBE_SHORTS')).toBe('youtube');
    expect(brandOf('INSTAGRAM_REELS')).toBe('instagram');
    expect(brandOf('FACEBOOK_REELS')).toBe('facebook');
    expect(brandOf('X')).toBe('x');
    expect(brandOf('SNAPCHAT')).toBeNull();
  });
  it('adds one @ to a handle and never two', () => {
    expect(atHandle('maker')).toBe('@maker');
    expect(atHandle('@maker')).toBe('@maker');
    expect(atHandle('  ')).toBe('');
  });
  it('counts only CAN_POST accounts as places it will post, and lists blocked and failed ones', () => {
    const split = splitDestinations(dest([
      { state: 'CAN_POST' },
      { state: 'SCHEDULED' },
      { state: 'BLOCKED', reason: 'Token expired', warning: 'Reconnect' },
      { state: 'FAILED', reason: 'Upload failed' },
      { state: 'CAN_POST', warning: 'Daily limit close' },
    ]));
    expect(split.canPost).toHaveLength(2);
    expect(split.scheduled).toHaveLength(1);
    expect(split.blocked.map((d) => d.reason)).toEqual(['Token expired', 'Upload failed']);
    expect(approveLabel(dest([{ state: 'POSTED' }]))).toBe('Approve');
    expect(approveLabel(dest([{ state: 'POSTED' }, { state: 'CAN_POST' }]))).toBe('Approve & post');
    expect(approveLabel(undefined)).toBe('Approve & post');
    // A blocked account's warning is not said twice.
    expect(split.warnings.map((d) => d.warning)).toEqual(['Daily limit close']);
  });
});

describe('plateText', () => {
  it('says why there is nothing to play', () => {
    expect(plateText(clip(), 'ready')).toBeNull();
    expect(plateText(clip(), 'loading')).toBeNull();
    expect(plateText(clip(), 'none')).toBe('No video yet');
    expect(plateText(clip({ errorMessage: 'Media removed after 30 days' }), 'none')).toBe('Media removed');
    expect(plateText(clip({ executionStatus: 'PROCESSING' as ClipListItem['executionStatus'] }), 'ready')).toBe('Still being made');
  });
});

describe('hasProblem', () => {
  it('marks rows the rail would warn about', () => {
    expect(hasProblem(clip())).toBe(false);
    expect(hasProblem(clip({ compliancePassed: false }))).toBe(true);
    expect(hasProblem(clip({ qualityIssue: 'Blurry' }))).toBe(true);
    expect(hasProblem(clip({ approvalStatus: 'NEEDS_REVIEW' }))).toBe(true);
  });
});

describe('BatchRuler', () => {
  it('always draws 20 slots', () => {
    expect(rulerSlots(['approved', 'current'])).toHaveLength(RULER_SLOTS);
    expect(rulerSlots(Array(25).fill('left'))).toHaveLength(RULER_SLOTS);
    expect(rulerSlots(['approved']).slice(1).every((s) => s === 'left')).toBe(true);
  });
  it('never uses lime, and the pending pulse stops when motion is reduced', () => {
    for (const s of ['approved', 'rejected', 'pending', 'current', 'left'] as const) expect(slotClass(s)).not.toMatch(/primary/);
    expect(slotClass('pending')).toContain('motion-reduce:animate-none');
  });
});

describe('BulkBar copy', () => {
  it('uses the spec wording for each group action', () => {
    expect(bulkLabels(3, 40)).toEqual({
      approveAll: 'Approve all 40',
      approveAllConfirm: 'Approve 40 clips and post? Confirm',
      approve: 'Approve 3',
      approveConfirm: 'Approve 3 clips and post? Confirm',
      reject: 'Reject 3',
      rejectConfirm: 'Reject 3 clips? Confirm',
    });
    expect(ARM_GUARD_MS).toBe(600);
  });
});

describe('KeyHelpDialog rows', () => {
  it('lists every key once, in plain words without dashes', () => {
    const keys = KEY_ROWS.map((r) => r.keys);
    expect(new Set(keys).size).toBe(keys.length);
    for (const row of KEY_ROWS) expect(row.action).not.toMatch(/[\u2013\u2014]/);
  });
  it('leaves only the watching keys for read-only members', () => {
    const watch = KEY_ROWS.filter((r) => !r.review).map((r) => r.keys);
    expect(watch).toEqual(expect.arrayContaining(['J or Down', 'K or Up', 'Space', 'M']));
    expect(watch).not.toContain('A');
  });
});
