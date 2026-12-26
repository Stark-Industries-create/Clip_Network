import fs from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
import type { CaptionStyleId, LayoutMode, SfxPresetId } from '@clip-network/shared';
import { buildAutoSfxCuesForCuts, buildSfxMixFilterGraph, type SfxCue } from './sfx-engine.js';
import { buildWordSyncedAss, type TimedSpeechCue } from './caption-engine.js';
import { coverFilter, facecamSplitFilterParts, landscapeFilterParts, pipFilterParts, speakerTrackingFilterParts, twoSpeakerFilterParts } from './layouts.js';
import { isLandscape, VERTICAL_FRAME, type FrameSize } from './frame.js';

export interface RenderVerticalClipOptions {
  sourceVideoPath: string;
  outputMp4Path: string;
  segments: ReadonlyArray<{ startSec: number; endSec: number }>;
  cues: readonly TimedSpeechCue[];
  assScript?: string;
  layout: LayoutMode;
  /** Size of the finished picture (1080x1920 when absent). On a landscape frame the layout is the recording's own framing. */
  frame?: FrameSize | undefined;
  captionStyle: CaptionStyleId;
  enableSfx: boolean;
  sfxCues?: readonly SfxCue[] | undefined;
  speakerShots?: readonly import('./layouts.js').SpeakerShot[];
  /** How much larger the wide picture is shown between speaker close-ups (1: whole picture, fit to the width). */
  wideScale?: number | undefined;
  /** Where an enlarged wide picture is cut: 0 keeps its left edge, 0.5 (default) both sides alike, 1 its right edge. */
  wideFocusX?: number | undefined;
  facecamCrop?: { x: number; y: number; width: number; height: number } | undefined;
  /** Horizontal centres (0-1) of the two faces for the two-speaker split, left to right. */
  speakerFaces?: readonly number[] | undefined;
  /** Editing style: colour and zoom filters on the framed picture, before captions are drawn. */
  videoFilter?: string | null | undefined;
  /** Editing style: denoise, EQ and compression on the dialogue, before effects and loudness. */
  voiceFilter?: string | null | undefined;
  /** Part of the source picture to use (fractions of width and height), applied before the layout. */
  crop?: { x: number; y: number; width: number; height: number } | null | undefined;
  /** Transition at every join between segments (`xfade` name and overlap); straight cuts when absent. */
  transition?: { xfade: string; durationSec: number } | null | undefined;
  /** Music bed: a file in the output folder, its level in dB and whether it gets quieter under speech. */
  music?: { file: string; volumeDb: number; duck: boolean } | null | undefined;
  pulseScore?: { volumeDb: number; duck: boolean } | undefined;
  /** Recorded sound effects (files in the output folder) used instead of the built-in synthesized ones. */
  sfxSamples?: Partial<Record<SfxPresetId, string>> | undefined;
  /** Cutaway shots (files in the output folder) drawn full-frame over the picture, on the finished timeline. */
  brolls?: readonly { file: string; atSec: number; durationSec: number; panel?: import('./context-panels.js').ContextPanel }[] | undefined;
  /** An extra ASS file in the output folder (template graphics), drawn above the captions. */
  overlayAssFile?: string | null | undefined;
  overlayBelowCaptions?: boolean;
  /** A bar that fills from left to right over the finished clip, drawn on top of everything. */
  progressBar?: { position: 'TOP' | 'BOTTOM'; color: string; durationSec: number } | null | undefined;
  /** Images (files in the output folder) that pop up over the captions for a moment, such as colour emoji. */
  stickers?: readonly StickerOverlay[] | undefined;
  /**
   * Make one still frame instead of the video: the picture at `atSec` on the finished timeline, written as a
   * JPEG to `file` (in the output folder). The filter graph is the video's own, so the frame is the export's
   * picture before compression. Sound is built and discarded.
   */
  still?: { atSec: number; file: string } | undefined;
  /**
   * Make a short stretch of the finished picture without captions, graphics or sound instead of the video, for effects
   * that need the frames themselves (depth words). The filter graph is the video's own up to the grade and zooms.
   */
  plate?: { atSec: number; durationSec: number; file: string } | undefined;
  /** Finished stretches of picture (files in the output folder) that replace the picture for their time, under the captions. */
  pictures?: readonly { file: string; atSec: number; durationSec: number }[] | undefined;
}

/** How much slower than a free server a step may run before it is stopped. */
const SLOW_SERVER_FACTOR = 4;

/**
 * The time limit of a step whose speed depends on the CPU, from what is generous on a free server. A host that limits a
 * busy server to 30 % of its CPU makes every step over three times slower: with the plain limits, clips that would have
 * finished were stopped, started over and failed after their last try. The limit is still there for a program that hangs.
 */
export function cpuStepMs(ms: number) {
  return ms * SLOW_SERVER_FACTOR;
}

/**
 * How long the final encode may take: two minutes plus five seconds per second of clip on a free server. A fixed two minutes failed a
 * 54-second clip with face tracking and zooms on a busy two-thread worker, twice, exactly at the limit.
 */
export function encodeTimeoutMs(outputSec: number) {
  return cpuStepMs(120_000 + Math.ceil(Math.max(0, outputSec) * 5_000));
}

export interface StickerOverlay { file: string; atSec: number; durationSec: number; x: number; y: number; sizePx: number }

/**
 * Stickers drawn for their moment, each sliding up 40 px over its first 0.15 s so it pops in. The image is
 * a single frame; `eof_action=repeat` keeps it on screen for the whole moment.
 */
export function stickerFilterParts(input: string, output: string, stickers: readonly StickerOverlay[]) {
  if (!stickers.length) return [`[${input}]null[${output}]`];
  const parts: string[] = [];
  let current = input;
  stickers.forEach((sticker, idx) => {
    const at = Math.max(0, sticker.atSec).toFixed(3);
    const until = (Math.max(0, sticker.atSec) + sticker.durationSec).toFixed(3);
    const size = Math.round(sticker.sizePx);
    const next = idx === stickers.length - 1 ? output : `vst${idx}`;
    parts.push(`movie=${safeFile(sticker.file)},scale=${size}:${size},format=rgba[sticker${idx}]`);
    parts.push(`[${current}][sticker${idx}]overlay=x=${Math.round(sticker.x)}:y=${Math.round(sticker.y)}+40*max(0\\,1-(t-${at})/0.15):` +
      `enable='between(t,${at},${until})':eof_action=repeat[${next}]`);
    current = next;
  });
  return parts;
}

/** Bar height in pixels (the same on every frame). */
const PROGRESS_BAR_PX = 12;

/**
 * A filled bar sliding in from the left as the clip plays. `overlay` evaluates its position every frame;
 * `drawbox` on FFmpeg 5.1 (the production image) does not re-evaluate its width, so it cannot grow.
 */
export function progressBarFilterParts(input: string, output: string, bar: { position: 'TOP' | 'BOTTOM'; color: string; durationSec: number },
  frame: FrameSize = VERTICAL_FRAME) {
  if (!/^#[0-9a-fA-F]{6}$/.test(bar.color)) throw new Error('Progress bar colour must be #RRGGBB');
  const seconds = Math.max(0.1, bar.durationSec).toFixed(3);
  const y = bar.position === 'TOP' ? 0 : frame.height - PROGRESS_BAR_PX;
  return [
    `color=c=0x${bar.color.slice(1)}:s=${frame.width}x${PROGRESS_BAR_PX}:r=30,format=yuva420p,colorchannelmixer=aa=0.95[pbar]`,
    `[${input}][pbar]overlay=x=-W+W*t/${seconds}:y=${y}:shortest=1[${output}]`,
  ];
}

/** Files referenced inside the filter graph must be plain names in the output folder. */
/** Files the render writes in its folder with the loudness of the voice and of the music bed, as mixed. */
export const MIX_LEVEL_FILES = { voice: 'voice-level.log', music: 'music-level.log' } as const;

/** Measures integrated loudness (EBU R128) and prints it to `file` frame by frame; the last value is the whole. */
function loudnessMeter(file: string) {
  return `ebur128=metadata=1,ametadata=mode=print:key=lavfi.r128.I:file=${safeFile(file)},anullsink`;
}

/** Integrated loudness (LUFS) from a meter file; null when it is missing or the track was silent. */
export function parseLoudnessLog(text: string): number | null {
  const values = [...text.matchAll(/lavfi\.r128\.I=(-?\d+(?:\.\d+)?)/g)].map((match) => Number(match[1]));
  const last = values.at(-1);
  return last === undefined || !Number.isFinite(last) || last <= -69 ? null : last;
}

function safeFile(name: string) {
  if (!/^[\w.-]{1,80}$/.test(name) || name.startsWith('.')) throw new Error('Unsafe media file name for the render');
  return name;
}

const STEREO = 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';

/** A still is made from this much picture before its moment, so filters that need a run-up have one. */
const STILL_RUN_UP_SEC = 1;

/**
 * The parts of the source a still at `atSec` (finished timeline) needs: parts that end before the run-up are
 * left out, the first part kept starts at the run-up (with a transition, the whole part, as its join needs it),
 * and the input is opened just before it. Times of the kept parts are relative to the opened input.
 */
export function stillSegments(all: ReadonlyArray<{ startSec: number; endSec: number }>, atSec: number, blendSec: number) {
  const from = Math.max(0, atSec - STILL_RUN_UP_SEC);
  let finished = 0;
  let first = all.length - 1;
  let startPtsSec = 0;
  for (const [idx, seg] of all.entries()) {
    const length = Math.max(0.1, seg.endSec - seg.startSec);
    // With a transition the next part starts `blendSec` before this one ends.
    if (finished + length + blendSec > from || idx === all.length - 1) {
      first = idx;
      startPtsSec = blendSec > 0 ? finished : Math.max(finished, from);
      break;
    }
    finished += length - blendSec;
  }
  const kept = all.slice(first).map((seg) => ({ ...seg }));
  kept[0]!.startSec = Math.min(kept[0]!.endSec - 0.05, kept[0]!.startSec + (startPtsSec - finished));
  const inputSeekSec = Math.max(0, Math.min(...kept.map((seg) => seg.startSec)) - STILL_RUN_UP_SEC);
  return {
    segments: kept.map((seg) => ({ startSec: seg.startSec - inputSeekSec, endSec: seg.endSec - inputSeekSec })),
    inputSeekSec,
    startPtsSec,
  };
}

/**
 * Which parts read the source together, as indexes per ffmpeg input. A part that starts before the one ahead of it (after a
 * cold open) begins a new input: one shared stream would keep every decoded picture in between in memory, gigabytes for
 * half a minute of video. Each of several inputs is read from just before its first part to just after its last, so none
 * waits for another to get there.
 */
export function sourceRuns(segments: ReadonlyArray<{ startSec: number; endSec: number }>) {
  const runs: number[][] = [];
  segments.forEach((seg, idx) => {
    if (idx === 0 || seg.startSec < segments[idx - 1]!.startSec) runs.push([idx]);
    else runs.at(-1)!.push(idx);
  });
  if (runs.length === 1) return [{ parts: runs[0]!, seekSec: 0, readSec: null }];
  return runs.map((parts) => {
    const seekSec = Math.max(0, Number((segments[parts[0]!]!.startSec - 0.5).toFixed(3)));
    return { parts, seekSec, readSec: Math.max(...parts.map((idx) => segments[idx]!.endSec)) - seekSec + 0.5 };
  });
}

/** The parts of the source up to `untilSec` on the finished timeline: what comes later is not decoded. */
export function segmentsUntil(all: ReadonlyArray<{ startSec: number; endSec: number }>, untilSec: number, blendSec: number) {
  const kept: { startSec: number; endSec: number }[] = [];
  let finished = 0;
  for (const seg of all) {
    // A part a transition leads into is kept whole enough for the transition.
    if (kept.length && finished >= untilSec) break;
    const length = Math.max(0.1, seg.endSec - seg.startSec);
    const wanted = Math.max(untilSec - finished, blendSec + 0.1);
    kept.push({ startSec: seg.startSec, endSec: Math.min(seg.endSec, seg.startSec + wanted) });
    finished += length - blendSec;
  }
  return kept;
}

export interface RenderedClipMetadata {
  outputMp4Path: string;
  durationSec: number;
  sizeBytes: number;
  sfxAppliedCount: number;
  captionCueCount: number;
}

/**
 * Video encoder arguments for the final render. `CLIP_VIDEO_ENCODER`: libx264 (default), h264_nvenc (NVIDIA)
 * or h264_qsv (Intel Quick Sync); a hardware encode that fails falls back to libx264. `CLIP_X264_PRESET`
 * (ultrafast..medium, default veryfast: about half the time of fast at the same CRF, slightly larger files)
 * and `CLIP_FFMPEG_THREADS` (encoder threads; default all cores) tune the CPU encoder.
 */
export function videoEncoderArgs(encoder = process.env['CLIP_VIDEO_ENCODER']?.trim() || 'libx264') {
  if (encoder === 'h264_nvenc') return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '21', '-b:v', '0', '-pix_fmt', 'yuv420p'];
  if (encoder === 'h264_qsv') return ['-c:v', 'h264_qsv', '-preset', 'faster', '-global_quality', '21', '-pix_fmt', 'nv12'];
  const wanted = process.env['CLIP_X264_PRESET']?.trim() ?? '';
  const preset = /^(ultrafast|superfast|veryfast|faster|fast|medium)$/.test(wanted) ? wanted : 'veryfast';
  const threads = encoderThreads();
  // High profile, level 4.1, capped at 8 Mb/s: what Instagram, Facebook, TikTok and YouTube Shorts take for 1080x1920
  // without a heavy re-encode. Two-second keyframes (60 frames at 30 fps) keep seeking and their own transcode clean.
  return ['-c:v', 'libx264', '-preset', preset, '-crf', '20', '-maxrate', '8M', '-bufsize', '16M',
    '-profile:v', 'high', '-level:v', '4.1', '-g', '60', '-pix_fmt', 'yuv420p', ...(threads ? ['-threads', String(threads)] : [])];
}

/**
 * x264 threads per render: CLIP_FFMPEG_THREADS when set; otherwise, when the worker runs several tasks at once
 * (WORKER_CONCURRENCY > 1), an equal share of the cores, so parallel renders and transcriptions do not fight
 * over the CPU. Null (ffmpeg's own default: every core) for a single-task worker.
 */
export function encoderThreads(env: NodeJS.ProcessEnv = process.env, cores = availableParallelism()): number | null {
  const configured = Number(env['CLIP_FFMPEG_THREADS']);
  if (Number.isInteger(configured) && configured >= 1 && configured <= 64) return configured;
  const concurrency = Number(env['WORKER_CONCURRENCY']);
  if (!Number.isInteger(concurrency) || concurrency <= 1) return null;
  return Math.max(2, Math.floor(cores / concurrency));
}

/**
 * Renders a short (1080x1920 9:16 unless `frame` says otherwise) with zero added logos, word-synced ASS karaoke
 * captions, optional split-screen facecam layout, procedural SFX, and -14 LUFS loudnorm.
 */
export async function renderVerticalShortWithSfx(
  opts: RenderVerticalClipOptions,
): Promise<RenderedClipMetadata> {
  const outDir = path.dirname(opts.outputMp4Path);
  fs.mkdirSync(outDir, { recursive: true });

  const assPath = opts.outputMp4Path.replace(/\.mp4$/i, '.ass');
  const frame = opts.frame ?? VERTICAL_FRAME;
  const assContent = opts.assScript ?? buildWordSyncedAss(opts.cues, opts.captionStyle, true, frame);
  fs.writeFileSync(assPath, assContent, 'utf8');

  const escapedAss = path.basename(assPath);
  const filterParts: string[] = [];
  const concatInputs: string[] = [];
  const blend = opts.transition && opts.segments.length > 1 && opts.transition.durationSec > 0 ? opts.transition : null;
  const partial = opts.still ?? opts.plate;
  const { segments: placed, inputSeekSec, startPtsSec } = partial
    ? stillSegments(opts.plate ? segmentsUntil(opts.segments, opts.plate.atSec + opts.plate.durationSec + 0.2, blend?.durationSec ?? 0) : opts.segments,
      partial.atSec, blend?.durationSec ?? 0)
    : { segments: opts.segments, inputSeekSec: 0, startPtsSec: 0 };

  // With blended cuts the sound is made in a pass of its own: ffmpeg reads ahead for crossfaded sound and keeps every
  // picture it passes on the way, which took over 4 GB for a half-minute clip. Straight cuts join both in one pass,
  // where each part's sound is held to the length of its picture.
  const soundApart = blend !== null && placed.length > 1;
  const soundParts: string[] = soundApart ? [] : filterParts;

  // One stream split per segment, so each part can be trimmed on its own. Audio keeps a delayed track on the same timeline
  // as the video and caption cues.
  const runs = sourceRuns(placed);
  // Times within the input each part is read from.
  const segments = placed.map((seg, idx) => {
    const { seekSec } = runs.find(({ parts }) => parts.includes(idx))!;
    return seekSec ? { startSec: seg.startSec - seekSec, endSec: seg.endSec - seekSec } : seg;
  });
  runs.forEach(({ parts }, input) => {
    const labels = (name: string) => parts.map((idx) => `[${name}${idx}]`).join('');
    soundParts.push(`[${input}:a]aresample=async=1:first_pts=0${parts.length > 1 ? `,asplit=${parts.length}` : ''}${labels('audio')}`);
    filterParts.push(`[${input}:v]${parts.length > 1 ? `split=${parts.length}` : 'null'}${labels('vsrc')}`);
  });
  // The safety options count for one input only, so each gets them.
  const sourceInputs = runs.flatMap(({ seekSec, readSec }) => ['-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0',
    ...(inputSeekSec + seekSec > 0 ? ['-ss', (inputSeekSec + seekSec).toFixed(3)] : []),
    ...(readSec ? ['-t', readSec.toFixed(3)] : []), '-i', path.resolve(opts.sourceVideoPath)]);
  segments.forEach((seg, idx) => {
    // Short fades at each cut: a cut through room tone or a breath otherwise starts with a click,
    // which makes the first frames feel abrupt. They sit inside the lead-in and tail pauses.
    const length = Math.max(0.1, seg.endSec - seg.startSec);
    // Kept short: a quiet first word can begin well under 0.1 s into the clip.
    const fadeIn = Math.min(0.05, length / 4);
    const fadeOut = Math.min(blend ? 0.05 : 0.2, length / 4);
    // xfade needs every input at the same frame rate, format and time base.
    // 30 fps straight after the cut: a 60 fps recording otherwise goes through every scale and overlay at 60.
    // Counted from the cut, not from the first picture found after it: a source whose picture starts late (a stream
    // copy cut between keyframes) otherwise comes out short and ahead of its sound. The first picture fills the gap,
    // and the second trim ends a picture that is held past the cut.
    filterParts.push(`[vsrc${idx}]trim=start=${seg.startSec}:end=${seg.endSec},setpts=PTS-${seg.startSec}/TB,fps=30:start_time=0,trim=duration=${length}${blend ? ',format=yuv420p,settb=AVTB' : ''}[v${idx}]`);
    soundParts.push(`[audio${idx}]atrim=start=${seg.startSec}:end=${seg.endSec},asetpts=PTS-STARTPTS,` +
      `afade=t=in:st=0:d=${fadeIn},afade=t=out:st=${(length - fadeOut).toFixed(3)}:d=${fadeOut}[a${idx}]`);
    concatInputs.push(`[v${idx}][a${idx}]`);
  });

  if (blend && soundApart) {
    // Each join overlaps the parts by the transition's length; offsets are on the finished timeline.
    let videoLabel = 'v0';
    let audioLabel = 'a0';
    let offset = 0;
    segments.forEach((seg, idx) => {
      if (idx === 0) { offset = seg.endSec - seg.startSec - blend.durationSec; return; }
      const last = idx === segments.length - 1;
      const nextVideo = last ? 'vjoin' : `vx${idx}`;
      const nextAudio = last ? 'ac' : `ax${idx}`;
      filterParts.push(`[${videoLabel}][v${idx}]xfade=transition=${blend.xfade}:duration=${blend.durationSec}:offset=${offset.toFixed(3)}[${nextVideo}]`);
      soundParts.push(`[${audioLabel}][a${idx}]acrossfade=d=${blend.durationSec}:c1=tri:c2=tri[${nextAudio}]`);
      videoLabel = nextVideo;
      audioLabel = nextAudio;
      offset += seg.endSec - seg.startSec - blend.durationSec;
    });
  } else {
    filterParts.push(`${concatInputs.join('')}concat=n=${segments.length}:v=1:a=1[vjoin][ac]`);
  }
  // A still starts part-way into the clip: the joined picture is moved back to its place on the finished timeline.
  const joined = startPtsSec > 0 ? 'vjoinat' : 'vjoin';
  if (startPtsSec > 0) filterParts.push(`[vjoin]setpts=PTS+${startPtsSec.toFixed(3)}/TB[vjoinat]`);
  const crop = opts.crop;
  const panels = (opts.brolls ?? []).filter(b => b.panel && frame.width === 1080 && frame.height === 1920);
  const vc = panels.length ? 'contextInput' : 'vc';
  filterParts.push(crop
    ? `[${joined}]crop=trunc(iw*${crop.width.toFixed(4)}/2)*2:trunc(ih*${crop.height.toFixed(4)}/2)*2:trunc(iw*${crop.x.toFixed(4)}):trunc(ih*${crop.y.toFixed(4)}),setsar=1[${vc}]`
    : `[${joined}]null[${vc}]`);
  if (panels.length) filterParts.push('[contextInput]split[vc][conversation]');

  if (isLandscape(frame)) {
    // A landscape frame keeps the recording's own framing: no crop to a face, no split.
    filterParts.push(...landscapeFilterParts('vc', 'vframed', frame));
  } else if (opts.layout === 'SPLIT_FACECAM_BOTTOM' && opts.facecamCrop) {
    filterParts.push(...facecamSplitFilterParts('vc', opts.facecamCrop, 'vframed', frame));
  } else if (opts.layout === 'PIP_FACECAM' && opts.facecamCrop) {
    filterParts.push(...pipFilterParts('vc', opts.facecamCrop, 'vframed', frame));
  } else if (opts.layout === 'TWO_SPEAKER_SPLIT' && opts.speakerFaces && opts.speakerFaces.length >= 2) {
    filterParts.push(...twoSpeakerFilterParts('vc', [opts.speakerFaces[0]!, opts.speakerFaces[1]!], 'vframed', frame));
  } else if (opts.layout !== 'CENTER_CROP_9_16' || opts.speakerShots) {
    // Preserve the scene when the creator has no verified facecam crop or the faces were not found.
    filterParts.push(...speakerTrackingFilterParts('vc', opts.speakerShots ?? [], 'vframed', frame, opts.wideScale ?? 1, opts.wideFocusX ?? 0.5));
  } else {
    filterParts.push(`[vc]${coverFilter(frame)},setsar=1[vframed]`);
  }
  // Cutaway shots cover the framed picture (so the grade applies to them too); the voice keeps playing.
  let framed = 'vframed';
  (opts.brolls ?? []).forEach((broll, idx) => {
    if (broll.panel) return;
    const at = Math.max(0, broll.atSec).toFixed(3);
    const until = (Math.max(0, broll.atSec) + broll.durationSec).toFixed(3);
    filterParts.push(`movie=${safeFile(broll.file)},trim=duration=${broll.durationSec.toFixed(3)},setpts=PTS-STARTPTS+${at}/TB,` +
      `${coverFilter(frame)},fps=30,format=yuv420p,setsar=1[broll${idx}]`);
    filterParts.push(`[${framed}][broll${idx}]overlay=eof_action=pass:enable='between(t,${at},${until})'[vb${idx}]`);
    framed = `vb${idx}`;
  });
  const overlay = opts.overlayAssFile ? `,ass='${safeFile(opts.overlayAssFile)}'` : '';
  // Colour and zoom change the picture only: captions are drawn afterwards, so they stay sharp and in place.
  const stickers = opts.stickers ?? [];
  const captioned = stickers.length || opts.progressBar ? 'vcaptioned' : 'vout';
  // zoompan (punch-ins) numbers its frames from zero, so a still that starts part-way in is put back in place.
  const retime = startPtsSec > 0 && opts.videoFilter ? `,setpts=PTS-STARTPTS+${startPtsSec.toFixed(3)}/TB` : '';
  const subtitles = `,ass='${escapedAss}'`;
  const layers = opts.overlayBelowCaptions ? overlay + subtitles : subtitles + overlay;
  const grade = `[${framed}]fps=30${opts.videoFilter ? `,${opts.videoFilter},setsar=1${retime}` : ''}`;
  if (opts.plate) {
    const at = Math.max(0, opts.plate.atSec);
    filterParts.push(`${grade}[vout]`, ...(soundApart ? [] : ['[ac]anullsink']), ...(panels.length ? ['[conversation]nullsink'] : []));
    await run('ffmpeg', ['-y', '-v', 'error',
      ...sourceInputs, '-filter_complex', filterParts.join(';'), '-map', '[vout]',
      // A few milliseconds early, so rounding never drops the first frame.
      '-ss', Math.max(0, at - 0.005).toFixed(3), '-t', opts.plate.durationSec.toFixed(3), '-fps_mode', 'cfr', '-r', '30',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '12', '-pix_fmt', 'yuv420p', path.resolve(outDir, safeFile(opts.plate.file))],
    { cwd: outDir, timeout: cpuStepMs(60_000), maxBuffer: 1024 * 1024 });
    return { outputMp4Path: '', durationSec: 0, sizeBytes: 0, sfxAppliedCount: 0, captionCueCount: 0 };
  }
  /** Draws the replaced stretches on `input` and says which picture the captions go on. */
  const withPictures = (input: string) => {
    let current = input;
    (opts.pictures ?? []).forEach((picture, idx) => {
      const at = Math.max(0, picture.atSec);
      filterParts.push(`movie=${safeFile(picture.file)},setpts=PTS-STARTPTS+${Math.max(0, at - 0.003).toFixed(4)}/TB[picture${idx}]`);
      filterParts.push(`[${current}][picture${idx}]overlay=eof_action=pass:enable='between(t,${Math.max(0, at - 0.005).toFixed(3)},` +
        `${(at + picture.durationSec - 0.02).toFixed(3)})'[pictured${idx}]`);
      current = `pictured${idx}`;
    });
    return current;
  };
  if (!panels.length && opts.pictures?.length) {
    filterParts.push(`${grade}[graded]`);
    const pictured = withPictures('graded');
    filterParts.push(`[${pictured}]null${layers}[${captioned}]`);
  } else if (!panels.length) filterParts.push(`${grade}${layers}[${captioned}]`);
  else {
    // Composite after zoom so the insert stays locked to its animated border.
    const active = panels.map(p => `between(t,${p.atSec.toFixed(3)},${(p.atSec+p.durationSec).toFixed(3)})`).join('+');
    filterParts.push(`${grade},drawbox=w=iw:h=ih:color=0x08090f:t=fill:enable='${active}'[base]`);
    filterParts.push('[conversation]scale=1080:608:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=1080:608:(ow-iw)/2:(oh-ih)/2:color=0x08090f,setsar=1,fps=30[widePanel]');
    filterParts.push(`[base][widePanel]overlay=0:816:enable='${active}'[deck0]`);
    panels.forEach((p,i) => {
      const t = p.atSec.toFixed(3), d = p.durationSec.toFixed(3);
      const still = p.panel!.still;
      const fit = 'scale=960:540:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=960:540:(ow-iw)/2:(oh-ih)/2:color=0x10121a,setsar=1';
      const motion = still
        ? `zoompan=z='1+0.045*on/${Math.ceil(p.durationSec*30)}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=${Math.ceil(p.durationSec*30)}:s=960x540:fps=30`
        : `fps=30,tpad=stop_mode=clone:stop_duration=${d}`;
      filterParts.push(`movie=${safeFile(p.file)},setpts=PTS-STARTPTS,${fit},${motion},trim=duration=${d},format=yuv420p,` +
        `pad=968:548:4:4:color=0xff2140,fade=in:d=0.14,fade=out:st=${(p.durationSec-0.14).toFixed(3)}:d=0.14,setpts=PTS-STARTPTS+${t}/TB[insert${i}]`);
      filterParts.push(`[deck${i}][insert${i}]overlay=56:'212+60*pow(max(0,1-(t-${t})/0.24),3)':eof_action=pass:enable='between(t,${t},${(p.atSec+p.durationSec).toFixed(3)})'[deck${i+1}]`);
    });
    const pictured = withPictures(`deck${panels.length}`);
    filterParts.push(`[${pictured}]null${layers}[${captioned}]`);
  }
  const stickered = stickers.length ? (opts.progressBar ? 'vstickered' : 'vout') : captioned;
  if (stickers.length) filterParts.push(...stickerFilterParts(captioned, stickered, stickers));
  if (opts.progressBar) filterParts.push(...progressBarFilterParts(stickered, 'vout', opts.progressBar, frame));
  if (opts.voiceFilter) soundParts.push(`[ac]${opts.voiceFilter}[avoice]`);
  let voice = opts.voiceFilter ? 'avoice' : 'ac';
  const durations = opts.segments.map((s) => Math.max(0.1, s.endSec - s.startSec));
  const overlapSec = blend ? blend.durationSec * (opts.segments.length - 1) : 0;
  const outputSec = durations.reduce((sum, sec) => sum + sec, 0) - overlapSec;
  const bed = opts.music ?? opts.pulseScore;
  if (bed) {
    // Cut to the clip's length: without ducking nothing else ends the loop, and its meter kept the render running
    // until the time limit stopped it. Each loop restarts the timestamps, so they are counted afresh before the cut.
    // Looped under the whole clip; with ducking it drops while someone speaks (sidechain on the voice).
    // A quiet 96 BPM pad. Integer cycles per four seconds avoid jumps at chord changes.
    const source = opts.music ? `amovie=${safeFile(opts.music.file)}:loop=0,asetpts=N/SR/TB`
      : "aevalsrc='(0.09*sin(2*PI*55*t)+0.07*sin(2*PI*110*t)+0.04*sin(2*PI*165*t)+0.03*sin(2*PI*220*t)+0.05*sin(2*PI*if(lt(mod(t,8),4),262,247)*t))*(0.3+0.7*exp(-4*mod(t,0.625)))*min(1,mod(t,0.625)*80)':s=48000" +
        `,afade=in:d=0.35,afade=out:st=${Math.max(0, outputSec - 0.6).toFixed(3)}:d=0.6`;
    soundParts.push(`${source},atrim=duration=${outputSec.toFixed(3)},aresample=48000,${STEREO},volume=${bed.volumeDb}dB[mus]`);
    soundParts.push(`[${voice}]${STEREO},asplit=3[vmain][vkey][vmeter]`);
    soundParts.push(bed.duck
      ? '[mus][vkey]sidechaincompress=threshold=0.02:ratio=12:attack=20:release=400,asplit=2[musbed][mmeter]'
      : '[mus]asplit=2[musbed][mmeter];[vkey]anullsink');
    // The voice and the music bed are each measured as mixed, so the render can say how far the music sits under
    // the voice (MIX_LEVEL_FILES, read with parseLoudnessLog).
    soundParts.push(`[vmeter]${loudnessMeter(MIX_LEVEL_FILES.voice)}`, `[mmeter]${loudnessMeter(MIX_LEVEL_FILES.music)}`);
    soundParts.push('[vmain][musbed]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[amusic]');
    voice = 'amusic';
  }

  const cuesToMix = opts.enableSfx ? (opts.sfxCues ?? buildAutoSfxCuesForCuts(durations)) : [];
  const sfxGraph = buildSfxMixFilterGraph({
    cues: cuesToMix,
    baseAudioLabel: voice,
    outputLabel: 'aout',
    samples: Object.fromEntries(Object.entries(opts.sfxSamples ?? {}).map(([preset, file]) => [preset, safeFile(file!)])),
  });
  soundParts.push(...sfxGraph.filterParts);

  if (opts.still) {
    // Only the parts around the frame are decoded; they keep their times on the finished timeline, so
    // captions, zooms, cutaways and the progress bar reach the frame as in the video.
    await run('ffmpeg', ['-y', '-v', 'error',
      ...sourceInputs,
      // Through RGB on purpose: some FFmpeg builds mix up the colour range when the JPEG encoder converts by itself.
      '-filter_complex', `${filterParts.join(';')};[vout]format=rgb24[vstill]${soundApart ? '' : `;[${sfxGraph.outputLabel}]anullsink`}`,
      '-map', '[vstill]', '-ss', Math.max(0, opts.still.atSec).toFixed(3), '-frames:v', '1', '-q:v', '2', '-update', '1',
      path.resolve(outDir, opts.still.file)],
    { cwd: outDir, timeout: cpuStepMs(60_000), maxBuffer: 1024 * 1024 });
    if (!fs.existsSync(path.resolve(outDir, opts.still.file))) throw new Error('No frame at that time');
    return { outputMp4Path: '', durationSec: 0, sizeBytes: 0, sfxAppliedCount: sfxGraph.appliedCueCount, captionCueCount: opts.cues.length };
  }

  const soundFile = soundApart ? path.resolve(opts.outputMp4Path.replace(/\.mp4$/i, '.sound.wav')) : null;
  if (soundFile) {
    await run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...sourceInputs,
      '-filter_complex', soundParts.join(';'), '-map', `[${sfxGraph.outputLabel}]`,
      '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', soundFile],
    { cwd: outDir, timeout: encodeTimeoutMs(outputSec), maxBuffer: 8 * 1024 * 1024 });
  }

  const encode = (encoder: string[]) => run(
    'ffmpeg',
    [
      '-y',
      // Only real errors on stderr: some filter chains warn on every frame, which filled the output buffer on long clips.
      '-hide_banner', '-loglevel', 'error',
      ...sourceInputs,
      ...(soundFile ? ['-i', soundFile] : []),
      // Cut to length once more at the very end: FFmpeg 5.1 (the production image) holds the last picture until the
      // source's next one, so a recording whose picture changes about once a second came out up to a second too long.
      '-filter_complex', `${filterParts.join(';')};[vout]trim=duration=${outputSec.toFixed(3)}[vcut]`,
      '-map', '[vcut]',
      '-map', soundFile ? `${runs.length}:a` : `[${sfxGraph.outputLabel}]`,
      ...encoder,
      // Constant 30 fps (the filter graph already makes 30), stereo AAC-LC at 48 kHz.
      '-fps_mode', 'cfr',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-ar', '48000',
      '-ac', '2',
      // No tags or chapters carried over from the source recording; the file says when it was made.
      '-map_metadata', '-1',
      '-map_chapters', '-1',
      '-metadata', `creation_time=${new Date().toISOString()}`,
      '-movflags', '+faststart',
      path.resolve(opts.outputMp4Path),
    ],
    { cwd: outDir, timeout: encodeTimeoutMs(outputSec), maxBuffer: 8 * 1024 * 1024 },
  );
  const encoder = videoEncoderArgs();
  try {
    await encode(encoder);
  } catch (error) {
    // A hardware encoder that is missing or busy must not fail the clip: encode it on the CPU instead.
    if (encoder[1] === 'libx264') throw error;
    await encode(videoEncoderArgs('libx264'));
  } finally {
    if (soundFile) fs.rmSync(soundFile, { force: true });
  }

  const stat = fs.statSync(opts.outputMp4Path);
  const totalDur = durations.reduce((a, b) => a + b, 0) - overlapSec;
  const probe = await run('ffprobe', [
    '-v', 'error', '-show_entries', 'stream=codec_type,width,height,duration',
    '-of', 'json', opts.outputMp4Path,
  ], { timeout: cpuStepMs(15_000), maxBuffer: 16_384 });
  const streams = (JSON.parse(probe.stdout) as {
    streams?: { codec_type: string; width?: number; height?: number; duration: string }[];
  }).streams ?? [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  const durationSec = Number(video?.duration);
  if (video?.width !== frame.width || video.height !== frame.height || !Number.isFinite(durationSec) ||
    durationSec <= 0 || Math.abs(durationSec - totalDur) > 0.25) {
    throw new Error(`Rendered video does not match the requested clip: got ${video?.width}x${video?.height}, ${durationSec.toFixed(2)} s; ` +
      `expected ${frame.width}x${frame.height}, ${totalDur.toFixed(2)} s`);
  }
  // The audio must run the whole clip: a truncated track plays as silence after the cut-off.
  if (!audio || !(Math.abs(Number(audio.duration) - durationSec) <= 0.25)) {
    throw new Error(`Rendered audio does not cover the whole clip: ${Number(audio?.duration).toFixed(2)} s of ${durationSec.toFixed(2)} s`);
  }

  return {
    outputMp4Path: opts.outputMp4Path,
    durationSec: Math.round(durationSec * 100) / 100,
    sizeBytes: stat.size,
    sfxAppliedCount: sfxGraph.appliedCueCount,
    captionCueCount: opts.cues.length,
  };
}
