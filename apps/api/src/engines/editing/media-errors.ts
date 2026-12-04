/** An uploaded file with no readable video length (not a video, damaged, or under 12 seconds). Retrying cannot help. */
export class UnreadableMediaError extends Error {
  constructor(readonly durationSec: number | null) {
    super(durationSec === null
      ? 'We couldn\'t read this video file. Upload an MP4, MOV or WebM that plays on your computer.'
      : 'This video is too short to clip. Upload one that is at least 12 seconds long.');
    this.name = 'UnreadableMediaError';
  }
}
