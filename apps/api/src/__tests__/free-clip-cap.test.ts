import { describe, expect, it } from 'vitest';
import { clipsAllowedThisRun, FREE_CLIPS_PER_RECORDING, MORE_MOMENTS_HOLD, MORE_REQUESTED_HOLD, ruleHookScores } from '../engines/editing/source-automation.js';

describe('hook grades for rule picks', () => {
  const plain = 'There is a table in the room with some papers on it.';

  it('grades the opening words, moved a little by the order of the picks, and leaves model grades alone', () => {
    const hooks = ruleHookScores([
      { rank: 12, startSec: 0, transcript: plain }, { rank: 30, startSec: 0, transcript: plain, scores: { hook: 77 } },
      { rank: 20, startSec: 0, transcript: plain }, { rank: 5, startSec: 0, transcript: plain },
    ]);
    expect(hooks).toEqual([53, undefined, 63, 43]);
    expect(ruleHookScores([{ rank: 1, startSec: 0, transcript: plain }])).toEqual([53]);
    // A vague opening is graded lower, one with a loud moment right away higher.
    expect(ruleHookScores([{ rank: 1, startSec: 0, transcript: 'And then it was just like that, you know.' }])[0]!).toBeLessThan(45);
    expect(ruleHookScores([{ rank: 1, startSec: 60, transcript: plain }], [61])).toEqual([61]);
  });

  it('puts a strong opening above a weak one that ranked higher', () => {
    const [weak, strong] = ruleHookScores([
      { rank: 30, startSec: 0, transcript: 'Hey guys, welcome back, let me just set this up.' },
      { rank: 10, startSec: 0, transcript: 'I lost $40,000 in one night and nobody knew about it.' },
    ]);
    expect(strong!).toBeGreaterThan(weak! + 20);
  });
});

describe('Free clips per recording', () => {
  it('lets Free make the first few clips of a recording on its own', () => {
    expect(clipsAllowedThisRun('FREE', null, 0)).toBe(FREE_CLIPS_PER_RECORDING);
    expect(clipsAllowedThisRun(undefined, null, 0)).toBe(FREE_CLIPS_PER_RECORDING);
  });

  it('counts clips an earlier pass already made', () => {
    expect(clipsAllowedThisRun('FREE', null, 2)).toBe(FREE_CLIPS_PER_RECORDING - 2);
    expect(clipsAllowedThisRun('FREE', MORE_MOMENTS_HOLD, 5)).toBe(0);
  });

  it('has no cap once more clips were asked for, or on a paid plan', () => {
    expect(clipsAllowedThisRun('FREE', MORE_REQUESTED_HOLD, 3)).toBeNull();
    expect(clipsAllowedThisRun('PRO', null, 0)).toBeNull();
  });
});
