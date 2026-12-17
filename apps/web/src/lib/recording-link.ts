/**
 * Where a recording opens, the same everywhere in the app (and in alerts: recordingPath in the API's
 * notifications.ts). A recording found on a channel opens the page where its moments are picked; a pasted link or an
 * upload is clipped whole, so it opens its own progress page unless it has moments to pick as well.
 */
export interface LinkedRecording {
  id: string;
  /** UPLOAD, PASTED_REPLAY, or how a channel's recording was found. */
  detectionSource?: string;
  /** Moments found and not made into a clip yet. */
  momentsCount?: number;
  clips?: readonly unknown[];
}

export function recordingHref(recording: LinkedRecording): string {
  const broughtIn = ['UPLOAD', 'PASTED_REPLAY'].includes(recording.detectionSource ?? '');
  return broughtIn && !recording.momentsCount ? `/replays/${recording.id}` : `/clips/new/video/${recording.id}`;
}

/** "12 moments ready to pick" before anyone has picked one, "11 moments left" after; null when there is none. */
export function momentsLabel(recording: LinkedRecording): string | null {
  const count = recording.momentsCount ?? 0;
  if (!count) return null;
  const word = `${count} ${count === 1 ? 'moment' : 'moments'}`;
  return recording.clips?.length ? `${word} left` : `${word} ready to pick`;
}
