import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { applyStylePatch, type ColorLook, type EditingStylePatch, type EditingStyleSpec, type MotionLook } from '@clip-network/shared';

/**
 * "Edit mine like this one": measures a short reference clip a person uploads (never fetched from a link, so only
 * footage they chose to hand us is read) and turns what can be measured into style settings. FFmpeg alone, so it
 * runs where the API runs: the pace of its cuts, white flash frames, how much of it is black and white, its
 * saturation, warmth and loudness. Captions are not read (there is no text recognition here), so a reference
 * never changes caption settings, and the result says so.
 */

export const REFERENCE_MAX_SECONDS = 180;
export const REFERENCE_MAX_BYTES = 150 * 1024 * 1024;

export interface ReferenceMeasures {
  durationSec: number;
  /** Cuts found (a frame change well above the change around it), at least 0.5 s apart. Jump cuts that barely change the picture (a static stream layout) can be missed. */
  cuts: number;
  cutsPer10s: number;
  /** One- or two-frame white flashes. */
  flashes: number;
  /** Share of sampled frames with almost no colour (0 to 1). */
  monoShare: number;
  /** Median saturation of the colour frames (FFmpeg signalstats SATAVG; ungraded talking-head footage measured about 6). */
  saturation: number;
  /** Median red-against-blue balance of the colour frames: above 0 is warm, below 0 is cool. */
  warmth: number;
  /** Integrated loudness; null when the clip has no sound. */
  loudnessLufs: number | null;
}

/** One frame as FFmpeg's metadata printer reports it. */
export interface ReferenceFrame {
  t: number;
  y: number;
  sat: number;
  u: number;
  v: number;
  /** FFmpeg scdet's change score against the previous frame (0 to 100). */
  score: number;
}

const median = (values: number[]) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/** Parses `metadata=print` output of scdet and signalstats into frames. */
export function parseFrameStats(text: string): ReferenceFrame[] {
  const frames: ReferenceFrame[] = [];
  let current: ReferenceFrame | null = null;
  for (const line of text.split(/\r?\n/)) {
    const head = /pts_time:([\d.]+)/.exec(line);
    if (line.startsWith('frame:') && head) {
      current = { t: Number(head[1]), y: 0, sat: 0, u: 128, v: 128, score: 0 };
      frames.push(current);
      continue;
    }
    if (!current) continue;
    const [key, value] = line.split('=');
    const n = Number(value);
    if (key === 'lavfi.signalstats.YAVG') current.y = n;
    else if (key === 'lavfi.signalstats.SATAVG') current.sat = n;
    else if (key === 'lavfi.signalstats.UAVG') current.u = n;
    else if (key === 'lavfi.signalstats.VAVG') current.v = n;
    else if (key === 'lavfi.scd.score') current.score = n;
  }
  return frames;
}


/** What the sampled frames say about the clip. Pure. */
export function measureFrames(frames: readonly ReferenceFrame[], durationSec: number, loudnessLufs: number | null): ReferenceMeasures {
  // A cut: a change score well above the usual frame-to-frame change around it (half a second each side at 30 fps),
  // so a jump cut in a still shot counts and steady motion does not.
  let cuts = 0;
  let lastCut = -1;
  for (let i = 1; i < frames.length; i++) {
    const near = [...frames.slice(Math.max(0, i - 15), i), ...frames.slice(i + 1, i + 16)].map((frame) => frame.score);
    const usual = median(near);
    const { t, score } = frames[i]!;
    if (score >= 3 && score >= Math.max(4 * usual, usual + 2.5) && t > 0.2 && t - lastCut >= 0.5) { cuts++; lastCut = t; }
  }
  // A flash: one or two frames much brighter than the frame before and the frame after them.
  let flashes = 0;
  for (let i = 1; i < frames.length - 1; i++) {
    const here = frames[i]!.y;
    if (here < 200 || frames[i - 1]!.y >= 200 || here - frames[i - 1]!.y < 60) continue;
    const next = frames[i + 1]!.y >= 200 && i + 2 < frames.length ? frames[i + 2]!.y : frames[i + 1]!.y;
    if (here - next >= 60) flashes++;
  }
  // A black-and-white frame has no colour at all (SATAVG under 1); dim footage alone stays above that.
  const mono = frames.filter((frame) => frame.sat < 1);
  const colour = frames.filter((frame) => frame.sat >= 1);
  return {
    durationSec,
    cuts,
    cutsPer10s: durationSec > 0 ? Math.round((cuts / durationSec) * 100) / 10 : 0,
    flashes,
    monoShare: frames.length ? Math.round((mono.length / frames.length) * 100) / 100 : 0,
    saturation: Math.round(median(colour.map((frame) => frame.sat)) * 10) / 10,
    warmth: Math.round(median(colour.map((frame) => frame.v - frame.u)) * 10) / 10,
    loudnessLufs,
  };
}

/**
 * Style settings for what was measured, as a patch over a base style, with a plain line per change. Only motion
 * and colour: our punch-ins and transitions are how a one-camera clip gets the reference's pace.
 */
export function styleFromReference(m: ReferenceMeasures): { patch: EditingStylePatch; changes: string[] } {
  const motion: Partial<MotionLook> = {};
  const color: Partial<ColorLook> = {};
  const changes: string[] = [];
  const pace = m.cutsPer10s;
  if (pace >= 8) {
    Object.assign(motion, { punchIns: 4, punchInZoomPct: 120, zoomRhythm: 'FAST', removePauses: true });
    changes.push(`Very fast pace (${pace} cuts every 10 s): four punch-ins, fast reframes, pauses removed`);
  } else if (pace >= 4) {
    Object.assign(motion, { punchIns: 3, punchInZoomPct: 116, zoomRhythm: 'FAST', removePauses: true });
    changes.push(`Fast pace (${pace} cuts every 10 s): three punch-ins, fast reframes, pauses removed`);
  } else if (pace >= 2) {
    Object.assign(motion, { punchIns: 2, punchInZoomPct: 112, zoomRhythm: 'STEADY', removePauses: true });
    changes.push(`Steady pace (${pace} cuts every 10 s): two punch-ins`);
  } else if (pace >= 0.5) {
    Object.assign(motion, { punchIns: 1, punchInZoomPct: 110, zoomRhythm: 'STEADY' });
    changes.push(`Slow pace (${pace} cuts every 10 s): one punch-in`);
  } else {
    Object.assign(motion, { punchIns: 0, zoomRhythm: 'OFF' });
    changes.push('Hardly any cuts: no punch-ins');
  }
  if (m.flashes > 0) {
    motion.transition = 'FLASH';
    changes.push(`White flashes between shots (${m.flashes} seen)`);
  }
  if (m.monoShare >= 0.8) {
    Object.assign(color, { profile: 'MONO', intensity: 70, lut: null });
    changes.push('Black and white');
  } else {
    if (m.monoShare >= 0.08) {
      motion.monoPunchIns = true;
      changes.push(`Black and white for part of it (${Math.round(m.monoShare * 100)}%): black and white while zoomed in`);
    }
    // Calibrated on one ungraded source and its own graded copies (docs/research): warmth is read against
    // saturation, since skin tones already make ordinary footage lean warm. Anything else keeps the base grade.
    const ratio = m.saturation > 0 ? m.warmth / m.saturation : 0;
    if (m.warmth >= 10 && ratio >= 1.15) {
      Object.assign(color, { profile: 'WARM', intensity: 35 });
      changes.push('Warm colour: warm grade');
    } else if (m.saturation >= 3 && m.warmth <= 0) {
      Object.assign(color, { profile: 'COOL', intensity: 35 });
      changes.push('Cool colour: cool grade');
    } else if (m.saturation >= 10) {
      Object.assign(color, { profile: 'VIVID', intensity: 45 });
      changes.push('Strong colour: vivid grade');
    } else if (m.saturation > 0 && m.saturation < 4.5) {
      Object.assign(color, { profile: 'FILM', intensity: 35 });
      changes.push('Muted colour: film grade');
    } else {
      changes.push('Natural colour: grade kept');
    }
  }
  return { patch: { motion, ...(Object.keys(color).length ? { color } : {}) }, changes };
}

const run = promisify(execFile);

/** A reference that cannot be used, in words for the person who uploaded it. */
export class ReferenceClipError extends Error {}

/**
 * FFmpeg input options for a file someone uploaded: only plain video containers, and only the one way of reading
 * it, so a playlist or concat file dressed up as a video cannot make FFmpeg open other files or addresses.
 */
export function referenceInputOptions(input: string) {
  return ['-protocol_whitelist', /^https?:\/\//.test(input) ? 'http,https,tcp,tls' : 'file',
    '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm'];
}

/**
 * Measures a reference clip, from a file on disk or a signed storage address. Throws ReferenceClipError for a file
 * that is not a usable video.
 */
export async function measureReference(input: string): Promise<ReferenceMeasures> {
  const guard = referenceInputOptions(input);
  const probe = await run('ffprobe', ['-v', 'error', ...guard, '-select_streams', 'v:0', '-show_entries', 'format=duration:stream=codec_type',
    '-of', 'json', input], { timeout: 20_000 }).catch(() => null);
  const info = probe ? JSON.parse(probe.stdout) as { format?: { duration?: string }; streams?: unknown[] } : null;
  const durationSec = Number(info?.format?.duration);
  if (!info?.streams?.length || !Number.isFinite(durationSec) || durationSec <= 0) throw new ReferenceClipError('That file is not a video we can read.');
  if (durationSec < 3) throw new ReferenceClipError('The reference is shorter than 3 seconds.');
  if (durationSec > REFERENCE_MAX_SECONDS) throw new ReferenceClipError('Use a reference of 3 minutes or less.');
  const video = await run('ffmpeg', ['-hide_banner', '-nostats', ...guard, '-i', input, '-an',
    '-vf', 'scale=160:-2,scdet=threshold=100,signalstats,metadata=print:file=-', '-f', 'null', '-'],
  { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
  const sound = await run('ffmpeg', ['-hide_banner', '-nostats', ...guard, '-i', input, '-vn', '-af', 'ebur128=framelog=quiet', '-f', 'null', '-'],
    { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 }).catch(() => null);
  const integrated = sound ? /I:\s+(-?[\d.]+) LUFS/.exec(sound.stderr) : null;
  const loudness = integrated && Number(integrated[1]) > -70 ? Number(integrated[1]) : null;
  return measureFrames(parseFrameStats(video.stdout), Math.round(durationSec * 10) / 10, loudness);
}

/** The base style with the reference's measured pace and colour. */
export function referencePlan(base: EditingStyleSpec, measures: ReferenceMeasures) {
  const { patch, changes } = styleFromReference(measures);
  return {
    spec: applyStylePatch(base, patch), changes, measures,
    notMeasured: 'Captions, fonts, music and sound effects are not read from a reference; they stay as in the style you started from.',
  };
}
