/** What someone sees when they need an uploaded original that is gone. */
export const ORIGINAL_REMOVED_MESSAGE = 'The uploaded video is no longer stored. Upload it again to make or change clips from it.';

/** An uploaded file that cannot be used: gone, not a video, damaged, or under 12 seconds. Retrying cannot help. */
export class UnreadableMediaError extends Error {
  constructor(readonly durationSec: number | null, message?: string) {
    super(message ?? (durationSec === null
      ? 'We couldn\'t read this video file. Upload an MP4, MOV or WebM that plays on your computer.'
      : 'This video is too short to clip. Upload one that is at least 12 seconds long.'));
    this.name = 'UnreadableMediaError';
  }
}
