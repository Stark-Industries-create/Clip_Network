import { describe, expect, it } from 'vitest';
import { correctionsOf, edgeShift, outcomeOf, publishabilityReport, type ClipHistory } from '../services/publishability.js';

let n = 0;
function clip(over: Partial<ClipHistory> = {}): ClipHistory {
  return {
    clipId: `c${n++}`, contentType: 'CONVERSATION', approvalStatus: 'AWAITING_APPROVAL',
    original: { startSec: 100, endSec: 130 }, versions: [], reviews: [], posted: false, ...over,
  };
}
const person = (action: string, clipVersion = 1) => ({ action, clipVersion, byPerson: true });

describe('Outcome of a clip', () => {
  it('approved as delivered is first pass; approved after a new version is corrected', () => {
    expect(outcomeOf(clip({ approvalStatus: 'APPROVED', reviews: [person('APPROVE')] }))).toBe('firstPass');
    expect(outcomeOf(clip({
      approvalStatus: 'APPROVED', reviews: [person('EDIT'), person('APPROVE', 2)],
      versions: [{ version: 2, kind: 'EDIT', changes: ['trim'], startSec: 98, endSec: 130 }],
    }))).toBe('corrected');
  });

  it('asking for changes or regenerating before approving is a correction, even on version 1', () => {
    expect(outcomeOf(clip({ reviews: [person('REQUEST_CHANGES'), person('APPROVE')] }))).toBe('corrected');
    expect(outcomeOf(clip({ reviews: [person('REGENERATE'), person('APPROVE')] }))).toBe('corrected');
  });

  it('the last decision counts; autopilot approvals and undecided clips are apart', () => {
    expect(outcomeOf(clip({ reviews: [person('APPROVE'), person('REJECT')] }))).toBe('rejected');
    expect(outcomeOf(clip({ approvalStatus: 'APPROVED' }))).toBe('autoApproved');
    expect(outcomeOf(clip({ approvalStatus: 'APPROVED', reviews: [{ action: 'APPROVE', clipVersion: 1, byPerson: false }] }))).toBe('autoApproved');
    expect(outcomeOf(clip())).toBe('undecided');
    expect(outcomeOf(clip({ reviews: [person('EDIT', 1)] }))).toBe('undecided');
    // Approved, then edited again: back in review, so the approval no longer counts.
    expect(outcomeOf(clip({
      reviews: [person('APPROVE'), person('EDIT')],
      versions: [{ version: 2, kind: 'EDIT', changes: ['cuts'], startSec: 100, endSec: 130 }],
    }))).toBe('undecided');
  });
});

describe('Corrections and edges', () => {
  const corrected = clip({
    approvalStatus: 'APPROVED', reviews: [person('APPROVE', 3)],
    versions: [
      { version: 2, kind: 'EDIT', changes: ['trim', 'captions'], startSec: 97, endSec: 136 },
      { version: 3, kind: 'REGENERATE', changes: ['editingStyleId', 'layout', 'mystery'], startSec: 97, endSec: 136 },
      { version: 4, kind: 'EDIT', changes: ['title'], startSec: 90, endSec: 136 },
    ],
  });

  it('counts each kind once, up to the approved version only', () => {
    expect([...correctionsOf(corrected)].sort()).toEqual(['captionText', 'edges', 'framing', 'look', 'other', 'regenerated']);
  });

  it('measures edges of the approved version against the delivered one', () => {
    expect(edgeShift(corrected)).toEqual({ start: -3, end: 6 });
    expect(edgeShift(clip({ reviews: [person('APPROVE')] }))).toBeNull();
  });
});

describe('Publishability report', () => {
  it('rates only decisions a person made and buckets edge moves', () => {
    const clips = [
      clip({ approvalStatus: 'APPROVED', reviews: [person('APPROVE')], posted: true }),
      clip({ approvalStatus: 'APPROVED', reviews: [person('APPROVE')], contentType: 'GAMEPLAY' }),
      clip({
        approvalStatus: 'APPROVED', reviews: [person('APPROVE', 2)],
        versions: [{ version: 2, kind: 'EDIT', changes: ['trim'], startSec: 98, endSec: 134 }],
      }),
      clip({
        approvalStatus: 'APPROVED', reviews: [person('APPROVE', 2)],
        versions: [{ version: 2, kind: 'EDIT', changes: ['trim', 'cuts'], startSec: 101, endSec: 130.1 }],
      }),
      clip({ approvalStatus: 'REJECTED', reviews: [person('REJECT')] }),
      clip({ approvalStatus: 'APPROVED' }),
      clip(), clip(),
    ];
    const report = publishabilityReport(clips);
    expect(report).toMatchObject({
      clips: 8, decidedByPerson: 5, firstPass: 2, corrected: 2, rejected: 1, autoApproved: 1, undecided: 2, posted: 1,
      percent: { firstPassPublishable: 40, manualCorrection: 50, rejected: 20, decidedCoverage: 62.5 },
    });
    expect(report.corrections).toMatchObject({ edges: 2, cutsInside: 1, captionText: 0 });
    expect(report.edges).toEqual({
      openingEarlier: { clips: 1, medianSec: 2 }, openingLater: { clips: 1, medianSec: 1 },
      endingLater: { clips: 1, medianSec: 4 }, endingEarlier: { clips: 0, medianSec: null },
    });
    expect(report.byContentType['GAMEPLAY']).toMatchObject({ clips: 1, firstPass: 1, percent: { firstPassPublishable: 100 } });
  });

  it('gives no rates when nobody decided anything', () => {
    const report = publishabilityReport([clip(), clip({ approvalStatus: 'APPROVED' })]);
    expect(report.percent).toEqual({ firstPassPublishable: null, manualCorrection: null, rejected: null, decidedCoverage: 0 });
    expect(publishabilityReport([]).percent.decidedCoverage).toBeNull();
  });
});
