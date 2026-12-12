/**
 * Where a pasted recording stands on its way to the first clip, as three named steps, a share for the bar and a
 * time-left estimate, so the wait reads as progress towards an end instead of a spinner (goal-gradient, Doherty).
 */
export interface WaitInput {
  detectionStatus: string;
  /** 0-1 while the recording is being analysed, null before. */
  analysisProgress: number | null;
  /** Seconds since the analysis started, from the server's clock; null while not being analysed. */
  analysisElapsedSec: number | null;
  durationSec: number;
  clips: { executionStatus: string }[];
}

export const WAIT_STEPS = ['Get the recording', 'Find the best moments', 'Make the first clip'] as const;

export interface WaitState {
  /** Index into WAIT_STEPS of the step under way. */
  step: number;
  /** 0-1 share of the whole wait, for the bar. */
  share: number;
  /** Best estimate of the seconds left until the first clip plays, or null when there is no honest one. */
  remainingSec: number | null;
  /** Running well past the estimate: say so instead of counting down past zero. */
  slow: boolean;
}

/** Rendering and storing the first clip once its moment is chosen (about a minute in production). */
export const FIRST_RENDER_SEC = 90;

/**
 * How long the analysis behind the first clip usually takes. Up to 10 minutes every moment is refined first: about
 * half the recording's length plus a minute. Longer recordings get a quick first pass that refines only the strongest
 * moment (a 20-minute talk: 4 minutes), so fetching and reading the recording dominates. Used until the analysis has
 * reported enough progress to measure its own pace, and as a ceiling on that pace while one long step reports nothing.
 */
export function expectedAnalysisSec(durationSec: number) {
  return durationSec <= 600 ? Math.max(120, Math.round(durationSec * 0.55) + 60) : Math.round(180 + durationSec * 0.08);
}

export function waitState(input: WaitInput): WaitState {
  if (input.clips.length > 0) {
    const started = input.clips.some((clip) => clip.executionStatus === 'RUNNING');
    return { step: 2, share: started ? 0.92 : 0.87, remainingSec: started ? 60 : FIRST_RENDER_SEC, slow: false };
  }
  if (input.analysisProgress == null || input.detectionStatus !== 'DETECTED') {
    return { step: 0, share: 0.03, remainingSec: null, slow: false };
  }
  const progress = Math.max(0, Math.min(1, input.analysisProgress));
  const elapsed = Math.max(0, input.analysisElapsedSec ?? 0);
  const expected = expectedAnalysisSec(input.durationSec);
  // Its own pace once it has done a tenth of the work for half a minute; the typical time before that.
  const measured = progress >= 0.1 && elapsed >= 30 ? (elapsed * (1 - progress)) / progress : null;
  // A long step that reports only when it ends (refining the strongest moment) would make the pace look slower every
  // second and the time left grow: the typical time left caps it.
  const analysisLeft = measured != null ? Math.min(measured, Math.max(60, expected - elapsed)) : expected - elapsed;
  const slow = elapsed > expected * 1.5 || analysisLeft < 0;
  const remainingSec = slow ? null : Math.round(analysisLeft + FIRST_RENDER_SEC);
  // The bar follows time when there is an estimate (so it moves every second), the reported progress otherwise.
  const timeShare = slow ? progress : elapsed / (elapsed + Math.max(1, analysisLeft));
  return { step: 1, share: 0.05 + 0.8 * Math.min(0.98, Math.max(progress, timeShare)), remainingSec, slow };
}

/** "About 6 min left", "Under a minute left", "Over an hour left". */
export function timeLeftLabel(seconds: number) {
  if (seconds < 60) return 'Under a minute left';
  if (seconds > 3600) return 'Over an hour left';
  return `About ${Math.round(seconds / 60)} min left`;
}
