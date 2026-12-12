/** The fields progress reads; a library recording has all of them. */
export interface ProgressRecording {
  detectionStatus: string;
  /** Set while the recording is being analysed. */
  analysisStartedAt?: string | null;
  clips?: { executionStatus?: string }[];
}

/**
 * Where a recording that is still being worked on stands, in words and as a share for a thin bar, so a card shows
 * movement instead of a bare status (Doherty). Null once there is nothing in progress.
 */
export function recordingProgress(recording: ProgressRecording): { text: string; share: number | null } | null {
  const clips = recording.clips ?? [];
  // DETECTED covers waiting its turn, held by the plan and waiting on the platform as well as being analysed; only
  // the last is "finding moments", so the card says so only once analysis has started.
  if (recording.detectionStatus === 'DETECTED') {
    return recording.analysisStartedAt ? { text: 'Finding the best moments…', share: null } : null;
  }
  if (recording.detectionStatus === 'FINALIZING') return { text: 'The platform is finishing the recording…', share: null };
  if (recording.detectionStatus === 'PROCESSING' && clips.length) {
    const done = clips.filter((c) => c.executionStatus === 'COMPLETED').length;
    return { text: `${done} of ${clips.length} clips ready`, share: done / clips.length };
  }
  return null;
}
