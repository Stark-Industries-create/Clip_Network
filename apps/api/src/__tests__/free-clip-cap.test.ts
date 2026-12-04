import { describe, expect, it } from 'vitest';
import { clipsAllowedThisRun, FREE_CLIPS_PER_RECORDING, MORE_MOMENTS_HOLD, MORE_REQUESTED_HOLD, ruleHookScores } from '../engines/editing/source-automation.js';

describe('hook grades for rule picks', () => {
  it('spreads rule picks by their rank in the recording and leaves model grades alone', () => {
    const hooks = ruleHookScores([
      { rank: 12 }, { rank: 30, scores: { hook: 77 } }, { rank: 20 }, { rank: 5 },
    ]);
    expect(hooks).toEqual([65, undefined, 85, 45]);
    expect(ruleHookScores([{ rank: 1 }])).toEqual([85]);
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
