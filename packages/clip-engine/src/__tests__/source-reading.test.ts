import { describe, expect, it } from 'vitest';
import { partsForBlend, planEditTimeline } from '../edit-timeline.js';
import { sourceRuns } from '../stream-pipeline.js';

const words = (...at: [string, number, number][]) => at.map(([text, startSec, endSec]) => ({
  text, startSec, endSec, words: [{ text, startSec, endSec }],
}));

describe('sourceRuns', () => {
  it('reads a clip in order through one input', () => {
    expect(sourceRuns([{ startSec: 1, endSec: 3 }, { startSec: 4, endSec: 9 }])).toEqual([{ parts: [0, 1], seekSec: 0, readSec: null }]);
  });

  it('gives a cold open its own input, read only around its moment', () => {
    const [open, body] = sourceRuns([{ startSec: 22, endSec: 24 }, { startSec: 25, endSec: 26 }, { startSec: 1, endSec: 30 }]);
    expect(open).toEqual({ parts: [0, 1], seekSec: 21.5, readSec: 5 });
    expect(body).toEqual({ parts: [2], seekSec: 0.5, readSec: 30 });
  });
});

describe('partsForBlend', () => {
  const parts = [{ startSec: 0, endSec: 4 }, { startSec: 5, endSec: 5.12 }, { startSec: 5.4, endSec: 9 }];

  it('leaves straight cuts alone', () => {
    expect(partsForBlend(parts, 0, null)).toEqual(parts);
  });

  it('drops a scrap without a word and keeps one with a word by closing the smaller gap', () => {
    expect(partsForBlend(parts, 0.35, words(['hello', 1, 2]))).toEqual([parts[0], parts[2]]);
    expect(partsForBlend(parts, 0.35, words(['no', 5, 5.12]))).toEqual([parts[0], { startSec: 5, endSec: 9 }]);
    expect(partsForBlend(parts, 0.35, null)).toEqual([parts[0], { startSec: 5, endSec: 9 }]);
  });

  it('never brings back what the editor cut: the clip then has straight cuts', () => {
    const cuts = [{ startSec: 4, endSec: 5 }, { startSec: 5.12, endSec: 5.4 }];
    const speech = words(['yes', 1, 2], ['no', 5, 5.12], ['then', 6, 7]);
    expect(partsForBlend(parts, 0.35, speech, cuts)).toBeNull();
    const plan = planEditTimeline({ durationSec: 9, cuts, cues: speech, transitionSec: 0.35 })!;
    expect(plan.blendSec).toBe(0);
    expect(plan.parts).toHaveLength(3);
  });
});
