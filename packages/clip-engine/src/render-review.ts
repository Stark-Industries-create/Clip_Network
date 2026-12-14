import type { EditCheck } from './edit-timeline.js';
import type { FrameSize } from './frame.js';

/**
 * Checks on the finished MP4 itself, measured after rendering: loudness, picture that freezes or goes black, and
 * captions drawn where the platform's own buttons and text sit. They join the plan-based checks (reviewEdit) on the
 * clip page and, like them, describe the clip without holding it back.
 */

export interface RenderSpan { startSec: number; endSec: number; durationSec: number }

/** Where drawn captions sat in one sampled frame, in output pixels (inclusive). */
export interface CaptionBox { atSec: number; x1: number; y1: number; x2: number; y2: number }

export interface RenderReviewInput {
  durationSec: number;
  frame: FrameSize;
  /** Integrated loudness and true peak of the finished audio; null readings mean nothing measurable. */
  loudness: { integratedLufs: number | null; truePeakDbtp: number | null };
  black: readonly RenderSpan[];
  /** Frozen picture (freezedetect); absent when it was not measured. */
  freeze?: readonly RenderSpan[];
  /** Caption boxes sampled from the rendered caption files, or null when the clip has no captions or none were measured. */
  captionBoxes: readonly CaptionBox[] | null;
  /** Seconds between caption samples, for turning sample counts into time. */
  captionSampleSec?: number;
}

/**
 * House loudness standard: about -14 LUFS integrated with true peak at or below -1 dBTP. No platform publishes a
 * target for Shorts, Reels or TikTok; -14 LUFS is the widely cited YouTube reference, so this is a starting point.
 */
export const LOUDNESS_TARGET_LUFS = -14;
export const LOUDNESS_TOLERANCE_LU = 2;
export const MAX_TRUE_PEAK_DBTP = -1;
/** Frozen picture shorter than this is a held reaction; longer reads as a stall. */
export const FROZEN_LIMIT_SEC = 2;

/**
 * Bands of a 1080x1920 Shorts frame covered by the player's own title, channel name and top bar. YouTube publishes
 * no organic Shorts safe zone; these follow third-party measurements of the player (top about 144 px, bottom about
 * 470 px) and scale with the frame height. The right-hand button column is not checked yet.
 */
export const SHORTS_UNSAFE_TOP_PX = 144;
export const SHORTS_UNSAFE_BOTTOM_PX = 470;
/** Overlap smaller than this (outline and shadow edges) is ignored. */
const SAFE_ZONE_SLACK_PX = 12;

const round1 = (value: number) => Math.round(value * 10) / 10;
const round2 = (value: number) => Math.round(value * 100) / 100;
const sec = (value: number) => `${round1(value).toFixed(1)} s`;
const clock = (value: number) => `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}`;

/**
 * Music under speech should sit well below the voice. Broadcast and podcast mixing practice keeps a music bed
 * about 10-20 dB under dialogue; closer than this the words compete with it. (Measured on the stems as mixed.)
 */
export const MIN_MUSIC_GAP_LU = 8;

/** How far the music bed sits under the voice, from the render's own meters (MIX_LEVEL_FILES). */
export function reviewMusicLevel(levels: { voiceLufs: number | null; musicLufs: number | null }): EditCheck | null {
  if (levels.voiceLufs === null || levels.musicLufs === null) return null;
  const gap = round1(levels.voiceLufs - levels.musicLufs);
  return gap >= MIN_MUSIC_GAP_LU
    ? { id: 'MUSIC_LEVEL', ok: true, detail: `Music sits ${gap.toFixed(1)} dB under the voice.`, value: gap }
    : { id: 'MUSIC_LEVEL', ok: false, detail: `Music sits only ${gap.toFixed(1)} dB under the voice, so it competes with the words. Keep it about ${MIN_MUSIC_GAP_LU} dB or more below.`, value: gap };
}

function loudnessCheck(loudness: RenderReviewInput['loudness']): EditCheck {
  const lufs = loudness.integratedLufs;
  if (lufs === null) {
    return { id: 'LOUDNESS', ok: false, detail: 'No measurable sound in the finished clip.' };
  }
  const peak = loudness.truePeakDbtp;
  const peakText = peak === null ? '' : `, true peak ${round1(peak)} dBTP`;
  const inRange = Math.abs(lufs - LOUDNESS_TARGET_LUFS) <= LOUDNESS_TOLERANCE_LU;
  const peakOk = peak === null || peak <= MAX_TRUE_PEAK_DBTP;
  const measured = `Loudness ${round1(lufs)} LUFS${peakText}.`;
  if (inRange && peakOk) return { id: 'LOUDNESS', ok: true, detail: measured, value: round1(lufs) };
  const advice = !inRange
    ? lufs < LOUDNESS_TARGET_LUFS ? ' Quieter than most Shorts: aim for about -14 LUFS.' : ' Louder than most Shorts: aim for about -14 LUFS.'
    : ' Peaks may distort: keep them at or below -1 dBTP.';
  return { id: 'LOUDNESS', ok: false, detail: `${measured}${advice}`, value: round1(lufs) };
}

function deadPictureCheck(input: RenderReviewInput): EditCheck {
  const black = input.black.filter((span) => span.durationSec >= 0.3);
  const frozen = (input.freeze ?? []).filter((span) => span.durationSec >= FROZEN_LIMIT_SEC);
  const worst = [...black.map((span) => ({ ...span, kind: 'black' as const })), ...frozen.map((span) => ({ ...span, kind: 'frozen' as const }))]
    .sort((a, b) => b.durationSec - a.durationSec)[0];
  if (!worst) {
    return {
      id: 'DEAD_PICTURE', ok: true, value: 0,
      detail: input.freeze ? 'No black or frozen picture.' : 'No black picture. Frozen picture was not measured.',
    };
  }
  const what = worst.kind === 'black' ? 'goes black' : 'freezes';
  return {
    id: 'DEAD_PICTURE', ok: false, value: round2(worst.durationSec), atSec: round2(worst.startSec),
    detail: `The picture ${what} for ${sec(worst.durationSec)} at ${clock(worst.startSec)}.`,
  };
}

/** Captions whose box reaches into the player's top or bottom band, in sampled frames. */
export function captionsInUnsafeBands(boxes: readonly CaptionBox[], frame: FrameSize): CaptionBox[] {
  const scale = frame.height / 1920;
  const topLimit = SHORTS_UNSAFE_TOP_PX * scale - SAFE_ZONE_SLACK_PX;
  const bottomLimit = frame.height - SHORTS_UNSAFE_BOTTOM_PX * scale + SAFE_ZONE_SLACK_PX;
  return boxes.filter((box) => box.y1 < topLimit || box.y2 > bottomLimit);
}

function safeZoneCheck(input: RenderReviewInput): EditCheck | null {
  if (!input.captionBoxes || input.captionBoxes.length === 0) return null;
  const step = input.captionSampleSec ?? 0.5;
  const unsafe = captionsInUnsafeBands(input.captionBoxes, input.frame);
  if (unsafe.length === 0) {
    return { id: 'SAFE_ZONE', ok: true, value: 0, detail: 'Captions stay clear of the Shorts title and top bar.' };
  }
  const seconds = Math.min(input.durationSec, unsafe.length * step);
  const first = unsafe[0]!.atSec;
  const below = unsafe.some((box) => box.y2 > input.frame.height / 2);
  const where = below ? 'under the Shorts title and channel name' : 'under the Shorts top bar';
  return {
    id: 'SAFE_ZONE', ok: false, value: round1(seconds), atSec: round2(first),
    detail: `Captions sit ${where} for about ${sec(seconds)}, from ${clock(first)}. Move them ${below ? 'up' : 'down'} a little.`,
  };
}

/** Checks measured on the finished render. Pure: the same measurements always give the same checks. */
export function reviewFinishedRender(input: RenderReviewInput): EditCheck[] {
  const checks: EditCheck[] = [loudnessCheck(input.loudness), deadPictureCheck(input)];
  const safe = safeZoneCheck(input);
  if (safe) checks.push(safe);
  return checks;
}
