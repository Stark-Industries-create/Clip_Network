import { describe, expect, it } from 'vitest';
import { expectedAnalysisSec, FIRST_RENDER_SEC, timeLeftLabel, waitState } from './wait-estimate';

const base = { detectionStatus: 'DETECTED', analysisProgress: null, analysisElapsedSec: null, durationSec: 900, clips: [] };

describe('the wait for the first clip', () => {
  it('waits its turn without promising a time', () => {
    expect(waitState(base)).toEqual({ step: 0, share: 0.03, remainingSec: null, slow: false });
  });

  it('uses the typical time until the analysis can measure its own pace', () => {
    const state = waitState({ ...base, analysisProgress: 0.05, analysisElapsedSec: 20 });
    expect(state.step).toBe(1);
    expect(state.remainingSec).toBe(expectedAnalysisSec(900) - 20 + FIRST_RENDER_SEC);
  });

  it('moves the bar with time before the analysis reports much', () => {
    const early = waitState({ ...base, analysisProgress: 0.02, analysisElapsedSec: 20 });
    const later = waitState({ ...base, analysisProgress: 0.02, analysisElapsedSec: 60 });
    expect(later.share).toBeGreaterThan(early.share);
  });

  it('then extrapolates from its own pace', () => {
    const state = waitState({ ...base, durationSec: 3600, analysisProgress: 0.5, analysisElapsedSec: 200 });
    expect(state.remainingSec).toBe(200 + FIRST_RENDER_SEC);
    expect(state.share).toBeCloseTo(0.05 + 0.8 * 0.5);
  });

  it('does not let the time left grow while one long step reports nothing', () => {
    // A 20-minute talk sits at 25 % while its strongest moment is refined.
    const at = (elapsed: number) => waitState({ ...base, durationSec: 1203, analysisProgress: 0.25, analysisElapsedSec: elapsed }).remainingSec!;
    expect(at(150)).toBeGreaterThanOrEqual(at(200));
  });

  it('says it is slow instead of counting down past zero', () => {
    const state = waitState({ ...base, analysisProgress: 0.02, analysisElapsedSec: expectedAnalysisSec(900) * 2 });
    expect(state).toMatchObject({ remainingSec: null, slow: true });
  });

  it('is in its last step once a moment is being made into a clip', () => {
    expect(waitState({ ...base, clips: [{ executionStatus: 'RUNNING' }] })).toMatchObject({ step: 2, remainingSec: 60 });
  });

  it('words the time left plainly', () => {
    expect(timeLeftLabel(30)).toBe('Under a minute left');
    expect(timeLeftLabel(330)).toBe('About 6 min left');
    expect(timeLeftLabel(4000)).toBe('Over an hour left');
  });
});
