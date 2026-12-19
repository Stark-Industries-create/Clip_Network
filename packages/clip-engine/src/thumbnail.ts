import type { StoryBeat } from '@clip-network/shared';

/**
 * Where the clip's still frame is taken from (docs/ENGINE_SOTA_PLAN.md, D). The renderer seeks here and lets FFmpeg's
 * `thumbnail` filter pick the most typical frame of the next THUMBNAIL_WINDOW_SEC, which skips blinks and blurred
 * frames. The frame people see in a grid or a feed should show the clip's strongest moment, so the window opens on
 * the peak line of its story beats (the line said with the most weight: the reaction, the reveal), else the payoff,
 * else 40% in as before. Finished-clip seconds.
 */

/** Seconds of frames the `thumbnail` filter chooses from (about 60 frames at 30 fps). */
export const THUMBNAIL_WINDOW_SEC = 2;
/** The first and last tenth of a clip are its edges: a title card, a fade, a cut-off reaction. */
const EDGE_SHARE = 0.1;
/** Into the beat by this share of its length: the speaker is mid-line, face and gesture at their fullest. */
const INTO_BEAT = 0.3;

const round = (value: number) => Math.round(value * 100) / 100;

export function thumbnailSeekSec(beats: readonly StoryBeat[] | null | undefined, durationSec: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= THUMBNAIL_WINDOW_SEC) return 0;
  const latest = Math.max(0, durationSec * (1 - EDGE_SHARE) - THUMBNAIL_WINDOW_SEC);
  const earliest = Math.min(latest, durationSec * EDGE_SHARE);
  const legacy = round(Math.max(0, durationSec * 0.4 - 1));
  const beat = beats?.find((b) => b.kind === 'PEAK') ?? beats?.find((b) => b.kind === 'PAYOFF');
  if (!beat || !(beat.endSec > beat.startSec) || beat.startSec >= durationSec) return legacy;
  const moment = beat.startSec + (Math.min(beat.endSec, durationSec) - beat.startSec) * INTO_BEAT;
  return round(Math.min(latest, Math.max(earliest, moment - THUMBNAIL_WINDOW_SEC / 2)));
}
