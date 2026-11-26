/**
 * Layout filter graphs for the 1080x1920 picture. Each builder takes the concatenated clip `[in]` and
 * produces `[out]`; the renderer picks one from the layout, the facecam crop and the faces it found.
 */

export interface SpeakerShot {
  start: number;
  end: number;
  center: number;
  /** A face that moves during the shot: smoothed [time, centre] points the frame follows (clip time). */
  path?: ReadonlyArray<readonly [number, number]>;
}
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
  const kept = points.filter((_, index) => index % stride === 0 || index === points.length - 1);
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
    const glide = previous && shot.start - previous.end < 0.05 && Math.abs(shotEndCenter(previous) - startCenter) > 0.005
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

/** The blurred, darkened full-frame backdrop used behind fitted pictures. */
const BACKDROP = 'scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=20:2,eq=brightness=-0.13,scale=1080:1920,setsar=1';

/**
 * Picture-in-picture: the scene fills the frame and the facecam sits in a bordered box near the top right,
 * above where bottom captions are drawn.
 */
export function pipFilterParts(input: string, crop: FacecamCrop, output: string): string[] {
  return [
    `[${input}]split=2[pip_scene][pip_cam]`,
    '[pip_scene]scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,setsar=1[pip_bg]',
    // 400 px wide keeps a face readable on a phone without hiding much of the scene.
    `[pip_cam]crop=${crop.width}:${crop.height}:${crop.x}:${crop.y},scale=400:-2:flags=lanczos,` +
      'pad=iw+12:ih+12:6:6:color=white,setsar=1[pip_box]',
    `[pip_bg][pip_box]overlay=W-w-48:160,setsar=1[${output}]`,
  ];
}

/** Height of each half in the two-speaker split. */
export const SPLIT_HALF_HEIGHT = 960;

/**
 * Two speakers stacked: the left face on top, the right face below, each in a 1080x960 close-up cut from
 * the scene scaled to 1440 px high (about 42% of a 16:9 frame's width per face). Faces sit a little above
 * the middle of a typical shot, so each window is centred at 45% of the height.
 */
export function twoSpeakerFilterParts(input: string, faces: readonly [number, number], output: string): string[] {
  const [left, right] = [...faces].sort((a, b) => a - b) as [number, number];
  const half = (label: string, center: number) =>
    `[${label}_in]scale=-2:1440:flags=lanczos,crop=1080:${SPLIT_HALF_HEIGHT}:` +
    `'max(0,min(iw-ow,iw*${round(center)}-ow/2))':'max(0,min(ih-oh,ih*0.45-oh/2))',setsar=1[${label}]`;
  return [
    `[${input}]split=2[split_top_in][split_bottom_in]`,
    half('split_top', left),
    half('split_bottom', right),
    // A thin dark seam keeps the two shots from reading as one picture.
    `[split_top][split_bottom]vstack=inputs=2,drawbox=x=0:y=${SPLIT_HALF_HEIGHT - 3}:w=iw:h=6:color=black@0.85:t=fill,setsar=1[${output}]`,
  ];
}

/**
 * The scene letterboxed over a blurred copy of itself, with speaker close-ups cut in during `shots` and
 * gliding between faces when shots follow each other.
 */
export function speakerTrackingFilterParts(input: string, shots: readonly SpeakerShot[], output: string): string[] {
  const parts = [
    shots.length ? `[${input}]split=3[scene][backdrop][focus]` : `[${input}]split=2[scene][backdrop]`,
    '[scene]scale=1080:1920:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,setsar=1[scene_fit]',
    `[backdrop]${BACKDROP}[scene_background]`,
    `[scene_background][scene_fit]overlay=(W-w)/2:(H-h)/2,setsar=1[${shots.length ? 'wide' : output}]`,
  ];
  if (shots.length) {
    const active = shots.map((shot) => `between(t,${round(shot.start)},${round(shot.end)})`).join('+');
    parts.push(`[focus]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920:` +
      `'max(0,min(iw-ow,iw*(${trackingCenterExpr(shots)})-ow/2))':(ih-oh)/2,setsar=1[portrait]`);
    parts.push(`[wide][portrait]overlay=enable='${active}'[${output}]`);
  }
  return parts;
}
