import { atHeight, even, letterboxHeight, VERTICAL_FRAME, type FrameSize } from './frame.js';

/**
 * Layout filter graphs, laid out on the 1080x1920 picture and scaled to other frames (`frame`). Each builder
 * takes the concatenated clip `[in]` and produces `[out]`; the renderer picks one from the layout, the facecam
 * crop and the faces it found.
 */

export interface SpeakerShot {
  start: number;
  end: number;
  center: number;
  /** A face that moves during the shot: smoothed [time, centre] points the frame follows (clip time). */
  path?: ReadonlyArray<readonly [number, number]>;
  /** A second person, right of `center`: the two are stacked, left one on top. */
  with?: number;
  /** The recording itself cuts to another picture where this shot starts, so the frame never glides into it. */
  cut?: boolean;
}

/** Shots one person or group fills; the rest stack two people. */
export const soloShots = <T extends SpeakerShot | { with?: number }>(shots: readonly T[]) => shots.filter((shot) => shot.with === undefined);
export interface FacecamCrop { x: number; y: number; width: number; height: number }

/** Seconds a speaker close-up takes to glide from one face to the next instead of jumping. */
export const TRACKING_EASE_SEC = 0.4;

const round = (value: number) => Number(value.toFixed(3));

/** Most follow points used per shot, so the FFmpeg expression stays short. */
const MAX_PATH_POINTS = 40;

/**
 * The shot's centre over time: its fixed centre, or a straight-line blend between its follow points
 * (held at the first and last point outside them).
 */
function shotCenterExpr(shot: SpeakerShot): string {
  const points = (shot.path ?? []).filter(([t, c]) => Number.isFinite(t) && Number.isFinite(c));
  if (points.length < 2) return String(round(shot.center));
  const stride = Math.ceil(points.length / MAX_PATH_POINTS);
  // Points close together in time but not in place are a jump (a camera cut, a removed pause): thinning never turns one into a glide.
  const jump = (index: number) => index > 0 && index < points.length && points[index]![0] - points[index - 1]![0] < 0.2
    && Math.abs(points[index]![1] - points[index - 1]![1]) >= 0.04;
  const kept = points.filter((_, index) => index % stride === 0 || index === points.length - 1 || jump(index) || jump(index + 1));
  let expr = String(round(kept.at(-1)![1]));
  for (let index = kept.length - 2; index >= 0; index -= 1) {
    const [t0, c0] = kept[index]!;
    const [t1, c1] = kept[index + 1]!;
    const span = Math.max(0.01, t1 - t0);
    expr = `if(lt(t,${round(t1)}),${round(c0)}+(${round(c1 - c0)})*clip((t-${round(t0)})/${round(span)},0,1),${expr})`;
  }
  return expr;
}

/** Where a shot ends up, for the glide into the next one. */
function shotEndCenter(shot: SpeakerShot) {
  const last = shot.path?.at(-1);
  return last && Number.isFinite(last[1]) ? last[1] : shot.center;
}

/**
 * The horizontal centre (0-1 of the source width) of the speaker close-up as an FFmpeg expression of `t`.
 * When one close-up follows another with no wide shot between them, the frame glides to the new face
 * over `easeSec` with an ease-in-out curve; otherwise each shot holds its centre, or follows its face
 * along the shot's smoothed `path` when the face moves. Outside every shot the
 * value is 0.5 (the close-up is hidden then anyway).
 */
export function trackingCenterExpr(shots: readonly SpeakerShot[], easeSec = TRACKING_EASE_SEC): string {
  const sorted = [...shots].sort((a, b) => a.start - b.start);
  let expr = '0.5';
  // Built from the last shot backwards so the first matching window wins.
  for (let index = sorted.length - 1; index >= 0; index -= 1) {
    const shot = sorted[index]!;
    const previous = sorted[index - 1];
    const startCenter = shot.path?.[0]?.[1] ?? shot.center;
    const glide = previous && !shot.cut && shot.start - previous.end < 0.05 && Math.abs(shotEndCenter(previous) - startCenter) > 0.005
      ? Math.min(easeSec, (shot.end - shot.start) / 2) : 0;
    let value = shotCenterExpr(shot);
    if (glide > 0) {
      const from = round(shotEndCenter(previous!));
      // Smoothstep on p = (t - start) / glide, clipped to 0..1, toward the (possibly moving) target.
      const p = `clip((t-${round(shot.start)})/${round(glide)},0,1)`;
      value = `(${from}+((${value})-${from})*${p}*${p}*(3-2*${p}))`;
    }
    expr = `if(between(t,${round(shot.start)},${round(shot.end)}),${value},${expr})`;
  }
  return expr;
}

/** The blurred, darkened backdrop (`width` x `height`) used behind fitted pictures, blurred at a quarter of its size. */
export function backdropFilter(width: number, height: number) {
  const w = even(width / 4);
  const h = even(height / 4);
  return `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},boxblur=20:2,eq=brightness=-0.13,scale=${width}:${height}`;
}

/**
 * The picture scaled to cover the whole frame, cropped at the centre. Cropped first, then scaled: the same
 * picture, but a 1920x1080 recording is no longer scaled to 3413x1920 on every frame only to throw most away.
 */
export function coverFilter(frame: FrameSize) {
  const { width, height } = frame;
  return `crop='min(iw,ih*${width}/${height})':'min(ih,iw*${height}/${width})',scale=${width}:${height}:flags=lanczos`;
}

/**
 * The recording's own framing on a landscape frame: the whole picture fitted inside it (black bars only when
 * the recording is not 16:9), with no crop, close-ups or backdrop.
 */
export function landscapeFilterParts(input: string, output: string, frame: FrameSize): string[] {
  return [`[${input}]scale=${frame.width}:${frame.height}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,` +
    `pad=${frame.width}:${frame.height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1[${output}]`];
}

/**
 * How much larger than fitted the scene is in the facecam split. Fitted, a 16:9 game filled only half of its panel
 * between blurred bands; at one and a half times the middle two thirds of it are shown, and the streamer below.
 */
export const SPLIT_SCENE_SCALE = 1.5;

/** Height of the scene in the facecam split's top panel. */
export function splitSceneHeight(topHeight: number, frame: FrameSize) {
  return even(Math.min(topHeight, letterboxHeight(frame) * SPLIT_SCENE_SCALE));
}

/**
 * Facecam split: the middle of the scene over a blurred copy of itself on top (1080x1152 on 9:16) and the facecam
 * cut out below (1080x768). The facecam crop is in pixels of the scene fitted to 1920x1080.
 */
export function facecamSplitFilterParts(input: string, crop: FacecamCrop, output: string, frame: FrameSize = VERTICAL_FRAME): string[] {
  const { width } = frame;
  const topHeight = even(atHeight(1152, frame));
  const bottomHeight = frame.height - topHeight;
  const sceneHeight = splitSceneHeight(topHeight, frame);
  return [
    `[${input}]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,split=2[vtop_in][vbot_in]`,
    '[vtop_in]split=2[scene][backdrop]',
    `[scene]crop=trunc(ih*${width}/${sceneHeight}/2)*2:ih,scale=${width}:${sceneHeight}:flags=lanczos,setsar=1[scene_fit]`,
    `[backdrop]${backdropFilter(width, topHeight)}[scene_background]`,
    '[scene_background][scene_fit]overlay=0:(H-h)/2[vtop]',
    `[vbot_in]crop=${crop.width}:${crop.height}:${crop.x}:${crop.y},scale=${width}:${bottomHeight}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${bottomHeight}[vbot]`,
    `[vtop][vbot]vstack=inputs=2,setsar=1[${output}]`,
  ];
}

/** Gap between the facecam box and the edges of the band it sits in (on the 9:16 frame). */
const PIP_MARGIN = 24;

/**
 * Picture-in-picture: the whole scene, letterboxed over a blurred copy of itself, with the facecam in a bordered
 * box centred in the band above it. Nothing of the scene is cut: a centre crop of a gameplay or screen-share
 * frame cut off what mattered on 24 of 30 test clips (crop benchmark, 2026-11-29). Bottom captions go in the band
 * below the scene. The facecam crop is in pixels of the scene fitted to 1920x1080, as for the facecam split.
 */
export function pipFilterParts(input: string, crop: FacecamCrop, output: string, frame: FrameSize = VERTICAL_FRAME): string[] {
  const { width, height } = frame;
  const band = Math.floor((height - letterboxHeight(frame)) / 2);
  const margin = atHeight(PIP_MARGIN, frame);
  // The box (with its 6 px border) fits the band; on a square frame the band is short, so the box is too.
  const boxHeight = even(Math.max(64, band - 2 * margin - 12));
  const boxWidth = even(width * 0.6);
  return [
    `[${input}]split=3[pip_scene][pip_backdrop][pip_cam_in]`,
    `[pip_scene]scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,setsar=1[pip_fit]`,
    `[pip_backdrop]${backdropFilter(width, height)},setsar=1[pip_bg]`,
    '[pip_bg][pip_fit]overlay=(W-w)/2:(H-h)/2[pip_wide]',
    `[pip_cam_in]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,` +
      `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y},` +
      `scale=${boxWidth}:${boxHeight}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,` +
      'pad=iw+12:ih+12:6:6:color=white,setsar=1[pip_box]',
    `[pip_wide][pip_box]overlay=(W-w)/2:(${band}-h)/2,setsar=1[${output}]`,
  ];
}

/** Height of each half in the two-speaker split on the 9:16 frame. */
export const SPLIT_HALF_HEIGHT = 960;

/**
 * Two speakers stacked: the left face on top, the right face below, each in a close-up half the frame high
 * (1080x960 on 9:16) cut from the scene scaled to one and a half halves high (1440 px on 9:16, about 42% of a
 * 16:9 frame's width per face). Faces sit a little above the middle of a typical shot, so each window is
 * centred at 45% of the height.
 */
export function twoSpeakerFilterParts(input: string, faces: readonly [number, number], output: string, frame: FrameSize = VERTICAL_FRAME): string[] {
  const [left, right] = [...faces].sort((a, b) => a - b) as [number, number];
  const halfHeight = even(frame.height / 2);
  const bottomHeight = frame.height - halfHeight;
  const half = (label: string, center: number, height: number) =>
    `[${label}_in]scale=-2:${even(halfHeight * 1.5)}:flags=lanczos,crop=${frame.width}:${height}:` +
    `'max(0,min(iw-ow,iw*${round(center)}-ow/2))':'max(0,min(ih-oh,ih*0.45-oh/2))',setsar=1[${label}]`;
  return [
    `[${input}]split=2[split_top_in][split_bottom_in]`,
    half('split_top', left, halfHeight),
    half('split_bottom', right, bottomHeight),
    // A thin dark seam keeps the two shots from reading as one picture.
    `[split_top][split_bottom]vstack=inputs=2,drawbox=x=0:y=${halfHeight - 3}:w=iw:h=6:color=black@0.85:t=fill,setsar=1[${output}]`,
  ];
}

/**
 * The scene letterboxed over a blurred copy of itself, with speaker close-ups cut in during `shots` and
 * gliding between faces when shots follow each other. Shots of two people (`with`) stack them.
 */
export function speakerTrackingFilterParts(
  input: string, allShots: readonly SpeakerShot[], output: string, frame: FrameSize = VERTICAL_FRAME, wideScale = 1, wideFocusX = 0.5,
): string[] {
  const { width, height } = frame;
  const shots = soloShots(allShots);
  const pairs = allShots.filter((shot) => shot.with !== undefined).sort((a, b) => a.start - b.start);
  // `wideScale` above 1 shows the wide picture larger (its sides cut), so it is not a thin strip between bands;
  // `wideFocusX` says where it is cut (0 keeps the left edge, 0.5 both sides alike, 1 the right edge).
  const box = Math.max(1, wideScale);
  const focus = Math.min(1, Math.max(0, wideFocusX));
  const fit = box > 1
    ? `scale=${even(width * box)}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,` +
      `crop='min(iw,${width})':ih:'(iw-ow)*${round(focus)}':0`
    : `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos`;
  const parts = [
    `[${input}]split=${2 + (shots.length ? 1 : 0) + (pairs.length ? 2 : 0)}[scene][backdrop]${shots.length ? '[focus]' : ''}${pairs.length ? '[pair_top_in][pair_bottom_in]' : ''}`,
    `[scene]${fit},setsar=1[scene_fit]`,
    `[backdrop]${backdropFilter(width, height)},setsar=1[scene_background]`,
    `[scene_background][scene_fit]overlay=(W-w)/2:(H-h)/2,setsar=1[${allShots.length ? 'wide' : output}]`,
  ];
  if (shots.length) {
    const active = shots.map((shot) => `between(t,${round(shot.start)},${round(shot.end)})`).join('+');
    // Cropped in the recording's own pixels, then scaled: this branch runs on every frame (overlay's enable only
    // hides it), and scaling the whole picture to 3413x1920 first cost about half of the render's CPU time.
    parts.push(`[focus]crop='min(iw,ih*${width}/${height})':'min(ih,iw*${height}/${width})':` +
      `'max(0,min(iw-ow,iw*(${trackingCenterExpr(shots)})-ow/2))':'(ih-oh)/2',scale=${width}:${height},setsar=1[portrait]`);
    parts.push(`[wide][portrait]overlay=enable='${active}'[${pairs.length ? 'followed' : output}]`);
  }
  if (pairs.length) {
    const active = pairs.map((shot) => `between(t,${round(shot.start)},${round(shot.end)})`).join('+');
    const topHeight = even(height / 2);
    const half = (name: string, rows: number, centers: readonly number[]) => {
      const center = pairs.reduceRight((rest, shot, index) => `if(between(t,${round(shot.start)},${round(shot.end)}),${round(centers[index]!)},${rest})`, '0.5');
      // As in the two-speaker split: two thirds of the height, centred at 45% of it. Cropped first, then scaled.
      return `[${name}_in]crop='min(iw,ih*2/3*${width}/${topHeight})':'ih*2/3*${rows}/${topHeight}':` +
        `'max(0,min(iw-ow,iw*(${center})-ow/2))':'max(0,min(ih-oh,ih*0.45-oh/2))',scale=${width}:${rows}:flags=lanczos,setsar=1[${name}]`;
    };
    parts.push(half('pair_top', topHeight, pairs.map((shot) => shot.center)), half('pair_bottom', height - topHeight, pairs.map((shot) => shot.with!)),
      `[pair_top][pair_bottom]vstack=inputs=2,drawbox=x=0:y=${topHeight - 3}:w=iw:h=6:color=black@0.85:t=fill,setsar=1[pair]`,
      `[${shots.length ? 'followed' : 'wide'}][pair]overlay=enable='${active}'[${output}]`);
  }
  return parts;
}
