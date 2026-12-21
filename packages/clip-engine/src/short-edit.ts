import type { ZoomRhythm } from '@clip-network/shared';
import { timedWords, type TimedSpeechCue } from './caption-engine.js';
import type { TimeRange } from './edit-plan.js';
import { VERTICAL_FRAME, type FrameSize } from './frame.js';
import { isKeyword } from './styled-edit.js';

/**
 * The short-form edit: how a clip channel paces a talking clip. The framing hard-cuts between a wide and a
 * tighter shot at phrase boundaries (a jump-cut feel even on one continuous take), emphatic lines get a bigger
 * punch-in, and the clip starts on the first word and ends just after the last. Everything here is pure and
 * deterministic, and both the render and the editor preview use it, so they agree.
 */

/** One stretch of the finished clip at one zoom (1 is the full frame). Times are finished-clip seconds. */
export interface ZoomShot {
  startSec: number; endSec: number; zoom: number;
  /** Where the zoom is centred, as a share of the frame's height; 0.42 (where faces sit) when absent. */
  focusY?: number;
}

/**
 * The shortest shot each rhythm allows, how long a single phrase may run before it is split, the tight zoom, and
 * the least time between punch-ins (editors keep the big zoom for the key claims, not every line).
 */
const RHYTHM = {
  STEADY: { minShotSec: 2.2, maxShotSec: 5, tight: 1.08, punchGapSec: 10 },
  FAST: { minShotSec: 1.1, maxShotSec: 3.2, tight: 1.12, punchGapSec: 6 },
} as const;

/** Silence kept before the first word, so its first sound is not clipped. */
export const HOOK_LEAD_SEC = 0.08;
/** Time kept after the last word: enough to let it ring, short enough that the clip loops cleanly. */
export const LOOP_TAIL_SEC = 0.3;

const round = (value: number) => Math.round(value * 1000) / 1000;

/** Whether a line is said with weight: an exclamation, a question, a number, or a short line of key words. */
export function isEmphatic(text: string, keywords: readonly string[] = []) {
  const trimmed = text.trim();
  if (/[!?]["')\]]?$/.test(trimmed)) return true;
  const words = trimmed.split(/\s+/).filter(Boolean);
  return words.some((word) => /\d/.test(word)) ||
    (words.length <= 4 && words.some((word) => isKeyword(word, keywords)));
}

/**
 * Where the framing changes: at the start of every phrase, plus inside phrases that run longer than the
 * rhythm allows (at the word start nearest each split point). Boundaries closer than the shortest shot are dropped.
 */
function shotBoundaries(cues: readonly TimedSpeechCue[], durationSec: number, rhythm: Exclude<ZoomRhythm, 'OFF'>) {
  const { minShotSec, maxShotSec } = RHYTHM[rhythm];
  const points: number[] = [];
  for (const cue of cues) {
    if (cue.endSec <= cue.startSec) continue;
    points.push(cue.startSec);
    const length = cue.endSec - cue.startSec;
    if (length <= maxShotSec) continue;
    const pieces = Math.ceil(length / maxShotSec);
    const starts = timedWords(cue).map((word) => word.startSec);
    for (let piece = 1; piece < pieces; piece += 1) {
      const target = cue.startSec + (length * piece) / pieces;
      const candidates = starts.filter((t) => t >= cue.startSec + minShotSec && t <= cue.endSec - minShotSec);
      points.push(candidates.length
        ? candidates.reduce((best, t) => Math.abs(t - target) < Math.abs(best - target) ? t : best)
        : target);
    }
  }
  const kept: number[] = [0];
  for (const point of points.sort((a, b) => a - b)) {
    if (point - kept.at(-1)! >= minShotSec && durationSec - point >= minShotSec) kept.push(round(point));
  }
  return kept;
}

/**
 * The clip's framing as shots covering it from start to end. The first shot is a little tight (the hook opens
 * close), a shot that opens on an emphatic phrase punches in to `punchZoom`, and the rest alternate between the
 * full frame and a slightly tighter one, so every boundary is a visible cut. Two punch-ins never follow each
 * other, and punch-ins keep the rhythm's minimum gap. Returns [] when the rhythm is OFF or there is no speech to follow.
 */
export function planZoomRhythm(cues: readonly TimedSpeechCue[], durationSec: number, options: {
  rhythm: ZoomRhythm | undefined; punchZoom: number; keywords?: readonly string[];
  /** The story's peak (planStoryBeats): its opening phrase gets the punch-in even when not said with emphasis. */
  peak?: { startSec: number; endSec: number } | null;
}): ZoomShot[] {
  const rhythm = options.rhythm ?? 'OFF';
  const spoken = cues.filter((cue) => cue.endSec > cue.startSec && cue.text.trim()).sort((a, b) => a.startSec - b.startSec);
  if (rhythm === 'OFF' || durationSec <= 0 || !spoken.length) return [];
  const { tight, punchGapSec } = RHYTHM[rhythm];
  const punch = round(Math.max(tight + 0.04, options.punchZoom));
  const starts = shotBoundaries(spoken, durationSec, rhythm);
  const shots: ZoomShot[] = [];
  const peak = options.peak;
  const opensPeak = (cue: TimedSpeechCue) => Boolean(peak) && cue.startSec >= peak!.startSec - 0.05 && cue.startSec < Math.min(peak!.endSec, peak!.startSec + 1);
  starts.forEach((startSec, index) => {
    const endSec = starts[index + 1] ?? durationSec;
    const opening = spoken.find((cue) => cue.startSec >= startSec - 0.05 && cue.startSec < endSec);
    const previous = shots.at(-1);
    const lastPunch = shots.filter((shot) => shot.zoom === punch).at(-1);
    const punchAllowed = !lastPunch || startSec - lastPunch.startSec >= punchGapSec;
    let zoom: number;
    if (index === 0) zoom = tight;
    else if (opening && punchAllowed && previous?.zoom !== punch && (isEmphatic(opening.text, options.keywords) || opensPeak(opening))) zoom = punch;
    else zoom = previous && previous.zoom > 1 ? 1 : tight;
    shots.push({ startSec: round(startSec), endSec: round(endSec), zoom: round(zoom) });
  });
  return shots;
}

/** Start times of the punch-in shots (the biggest zoom, after the opening shot): where a whoosh fits. */
export function punchShotStarts(shots: readonly ZoomShot[]) {
  const top = Math.max(1, ...shots.map((shot) => shot.zoom));
  return shots.filter((shot, index) => index > 0 && top > 1 && shot.zoom === top && top > shots[0]!.zoom).map((shot) => shot.startSec);
}

/** The punched-in stretches of a zoom rhythm: the shots at its tightest zoom after the opening shot (punchShotStarts). */
export function punchShotRanges(shots: readonly ZoomShot[]): TimeRange[] {
  const starts = new Set(punchShotStarts(shots));
  return shots.filter((shot) => starts.has(shot.startSec)).map(({ startSec, endSec }) => ({ startSec, endSec }));
}

/**
 * An FFmpeg `hue` that drains the colour while the picture is punched in, and leaves it alone between. Put it before
 * `zoompan`, where `t` is still the clip's time. Null without punch-ins.
 */
export function monoPunchFilter(ranges: readonly TimeRange[]): string | null {
  if (!ranges.length) return null;
  return `hue=s=0:enable='${ranges.map((range) => `between(t,${range.startSec},${range.endSec})`).join('+')}'`;
}

/**
 * An FFmpeg `zoompan` that holds each shot's zoom and cuts between them, centred across and a little above the
 * middle (where faces sit), clamped to the picture. Null when every shot is the full frame.
 */
export function zoomShotsFilter(shots: readonly ZoomShot[], frame: FrameSize = VERTICAL_FRAME, focusY = 0.42): string | null {
  const zoomed = shots.filter((shot) => shot.zoom > 1.001);
  if (!zoomed.length) return null;
  // Each shot adds its extra zoom while the clock is inside it; shots never overlap, so the sum is one shot's zoom.
  const z = `1${zoomed.map((shot) => `+${(shot.zoom - 1).toFixed(3)}*gte(it,${shot.startSec})*lt(it,${shot.endSec})`).join('')}`;
  // A shot with its own centre (a wide picture zooms about its middle) moves the focus while it is on screen.
  const moved = zoomed.filter((shot) => shot.focusY !== undefined && Math.abs(shot.focusY - focusY) > 0.001);
  const fy = `${focusY}${moved.map((shot) => `+${(shot.focusY! - focusY).toFixed(3)}*gte(it,${shot.startSec})*lt(it,${shot.endSec})`).join('')}`;
  return `zoompan=z='${z}':x='iw/2-(iw/zoom/2)':y='max(0,min(ih-ih/zoom,ih*(${fy})-ih/zoom/2))':d=1:s=${frame.width}x${frame.height}:fps=30`;
}

/** The most sound kept after the last word: a laugh, a scream or the crowd reacting is the payoff, not dead air. */
export const REACTION_TAIL_SEC = 2.5;
/** The most sound kept right before the first word, when it runs straight into it (a gasp, a laugh). */
export const REACTION_LEAD_SEC = 1.2;

/**
 * The stretches to cut so the clip starts on its first word and ends just after its last (clip seconds, before
 * any other cut). Short silences are left alone; nothing is cut without timed words, or when too little would remain.
 *
 * `sound` (clip seconds, the parts of the audio that are not silent, as the pause plan keeps them) protects
 * reactions: sound that runs on from the last word is kept up to `REACTION_TAIL_SEC`, and sound that runs straight
 * into the first word up to `REACTION_LEAD_SEC`. Without it only the words count.
 */
export function speechTrim(cues: readonly TimedSpeechCue[], durationSec: number, sound?: readonly TimeRange[] | null): TimeRange[] {
  const words = cues.flatMap((cue) => timedWords(cue)).filter((word) => word.endSec > word.startSec);
  if (!words.length) return [];
  const first = Math.min(...words.map((word) => word.startSec));
  const last = Math.max(...words.map((word) => word.endSec));
  const runAt = (t: number) => sound?.find((range) => range.startSec <= t + 0.05 && range.endSec >= t - 0.05);
  let lead = first - HOOK_LEAD_SEC;
  const before = runAt(first);
  if (before && before.startSec < lead && first - before.startSec <= REACTION_LEAD_SEC) lead = before.startSec;
  let tail = last + LOOP_TAIL_SEC;
  const after = runAt(last);
  if (after && after.endSec > tail) tail = Math.min(after.endSec, last + REACTION_TAIL_SEC);
  // A short breath can separate the line and a response. Keep the next sustained sound inside
  // the same bounded tail. The pause planner already pads both sides of a gap by 120 ms.
  const response = sound?.find((range) => range.startSec > last + 0.05);
  if (response && response.startSec - last <= 1 && response.endSec - response.startSec >= 0.5) {
    tail = Math.max(tail, Math.min(response.endSec, last + REACTION_TAIL_SEC));
  }
  const cuts: TimeRange[] = [];
  if (lead >= 0.2) cuts.push({ startSec: 0, endSec: round(lead) });
  if (durationSec - tail >= 0.25) cuts.push({ startSec: round(tail), endSec: round(durationSec) });
  const kept = durationSec - cuts.reduce((sum, cut) => sum + cut.endSec - cut.startSec, 0);
  return kept >= 1 ? cuts : [];
}
