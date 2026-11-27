import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
import type { CaptionStyleId, LayoutMode, SfxPresetId } from '@clip-network/shared';
import { buildAutoSfxCuesForCuts, buildSfxMixFilterGraph, type SfxCue } from './sfx-engine.js';
import { buildWordSyncedAss, type TimedSpeechCue } from './caption-engine.js';
import { pipFilterParts, speakerTrackingFilterParts, twoSpeakerFilterParts } from './layouts.js';

export interface RenderVerticalClipOptions {
  sourceVideoPath: string;
  outputMp4Path: string;
  segments: ReadonlyArray<{ startSec: number; endSec: number }>;
  cues: readonly TimedSpeechCue[];
  assScript?: string;
  layout: LayoutMode;
  captionStyle: CaptionStyleId;
  enableSfx: boolean;
  sfxCues?: readonly SfxCue[] | undefined;
  speakerShots?: readonly { start: number; end: number; center: number }[];
  facecamCrop?: { x: number; y: number; width: number; height: number } | undefined;
  /** Horizontal centres (0-1) of the two faces for the two-speaker split, left to right. */
  speakerFaces?: readonly number[] | undefined;
  /** Editing style: colour and zoom filters on the framed 1080x1920 picture, before captions are drawn. */
  videoFilter?: string | null | undefined;
  /** Editing style: denoise, EQ and compression on the dialogue, before effects and loudness. */
  voiceFilter?: string | null | undefined;
  /** Part of the source picture to use (fractions of width and height), applied before the layout. */
  crop?: { x: number; y: number; width: number; height: number } | null | undefined;
  /** Transition at every join between segments (`xfade` name and overlap); straight cuts when absent. */
  transition?: { xfade: string; durationSec: number } | null | undefined;
  /** Music bed: a file in the output folder, its level in dB and whether it gets quieter under speech. */
  music?: { file: string; volumeDb: number; duck: boolean } | null | undefined;
  /** Recorded sound effects (files in the output folder) used instead of the built-in synthesized ones. */
  sfxSamples?: Partial<Record<SfxPresetId, string>> | undefined;
  /** Cutaway shots (files in the output folder) drawn full-frame over the picture, on the finished timeline. */
  brolls?: readonly { file: string; atSec: number; durationSec: number }[] | undefined;
  /** An extra ASS file in the output folder (template graphics), drawn above the captions. */
  overlayAssFile?: string | null | undefined;
  /** A bar that fills from left to right over the finished clip, drawn on top of everything. */
  progressBar?: { position: 'TOP' | 'BOTTOM'; color: string; durationSec: number } | null | undefined;
  /** Images (files in the output folder) that pop up over the captions for a moment, such as colour emoji. */
  stickers?: readonly StickerOverlay[] | undefined;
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

/** Bar height in pixels on the 1080x1920 frame. */
const PROGRESS_BAR_PX = 12;

/**
 * A filled bar sliding in from the left as the clip plays. `overlay` evaluates its position every frame;
 * `drawbox` on FFmpeg 5.1 (the production image) does not re-evaluate its width, so it cannot grow.
 */
export function progressBarFilterParts(input: string, output: string, bar: { position: 'TOP' | 'BOTTOM'; color: string; durationSec: number }) {
  if (!/^#[0-9a-fA-F]{6}$/.test(bar.color)) throw new Error('Progress bar colour must be #RRGGBB');
  const seconds = Math.max(0.1, bar.durationSec).toFixed(3);
  const y = bar.position === 'TOP' ? 0 : 1920 - PROGRESS_BAR_PX;
  return [
    `color=c=0x${bar.color.slice(1)}:s=1080x${PROGRESS_BAR_PX}:r=30,format=yuva420p,colorchannelmixer=aa=0.95[pbar]`,
    `[${input}][pbar]overlay=x=-W+W*t/${seconds}:y=${y}:shortest=1[${output}]`,
  ];
}

/** Files referenced inside the filter graph must be plain names in the output folder. */
function safeFile(name: string) {
  if (!/^[\w.-]{1,80}$/.test(name) || name.startsWith('.')) throw new Error('Unsafe media file name for the render');
  return name;
}

const STEREO = 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';

export interface RenderedClipMetadata {
  outputMp4Path: string;
  durationSec: number;
  sizeBytes: number;
  sfxAppliedCount: number;
  captionCueCount: number;
}

/**
 * Renders a 1080x1920 (9:16) vertical short with zero added logos, word-synced ASS karaoke
 * captions, optional split-screen facecam layout, procedural SFX, and -14 LUFS loudnorm.
 */
export async function renderVerticalShortWithSfx(
  opts: RenderVerticalClipOptions,
): Promise<RenderedClipMetadata> {
  const outDir = path.dirname(opts.outputMp4Path);
  fs.mkdirSync(outDir, { recursive: true });

  const assPath = opts.outputMp4Path.replace(/\.mp4$/i, '.ass');
  const assContent = opts.assScript ?? buildWordSyncedAss(opts.cues, opts.captionStyle);
  fs.writeFileSync(assPath, assContent, 'utf8');

  const escapedAss = path.basename(assPath);
  const filterParts: string[] = [];
  const concatInputs: string[] = [];

  // Preserve a delayed audio track on the same timeline as the video and caption cues.
  const audioSegments = opts.segments.map((_, idx) => `[audio${idx}]`).join('');
  filterParts.push(
    opts.segments.length === 1
      ? '[0:a]aresample=async=1:first_pts=0[audio0]'
      : `[0:a]aresample=async=1:first_pts=0,asplit=${opts.segments.length}${audioSegments}`,
  );
  const blend = opts.transition && opts.segments.length > 1 && opts.transition.durationSec > 0 ? opts.transition : null;
  // One video stream split per segment, like the audio, so each part can be trimmed on its own.
  const videoSegments = opts.segments.map((_, idx) => `[vsrc${idx}]`).join('');
  filterParts.push(opts.segments.length === 1 ? '[0:v]null[vsrc0]' : `[0:v]split=${opts.segments.length}${videoSegments}`);
  opts.segments.forEach((seg, idx) => {
    // Short fades at each cut: a cut through room tone or a breath otherwise starts with a click,
    // which makes the first frames feel abrupt. They sit inside the lead-in and tail pauses.
    const length = Math.max(0.1, seg.endSec - seg.startSec);
    // Kept short: a quiet first word can begin well under 0.1 s into the clip.
    const fadeIn = Math.min(0.05, length / 4);
    const fadeOut = Math.min(blend ? 0.05 : 0.2, length / 4);
    // xfade needs every input at the same frame rate, format and time base.
    filterParts.push(`[vsrc${idx}]trim=start=${seg.startSec}:end=${seg.endSec},setpts=PTS-STARTPTS${blend ? ',fps=30,format=yuv420p,settb=AVTB' : ''}[v${idx}]`);
    filterParts.push(`[audio${idx}]atrim=start=${seg.startSec}:end=${seg.endSec},asetpts=PTS-STARTPTS,` +
      `afade=t=in:st=0:d=${fadeIn},afade=t=out:st=${(length - fadeOut).toFixed(3)}:d=${fadeOut}[a${idx}]`);
    concatInputs.push(`[v${idx}][a${idx}]`);
  });

  if (blend) {
    // Each join overlaps the parts by the transition's length; offsets are on the finished timeline.
    let videoLabel = 'v0';
    let audioLabel = 'a0';
    let offset = 0;
    opts.segments.forEach((seg, idx) => {
      if (idx === 0) { offset = seg.endSec - seg.startSec - blend.durationSec; return; }
      const last = idx === opts.segments.length - 1;
      const nextVideo = last ? 'vjoin' : `vx${idx}`;
      const nextAudio = last ? 'ac' : `ax${idx}`;
      filterParts.push(`[${videoLabel}][v${idx}]xfade=transition=${blend.xfade}:duration=${blend.durationSec}:offset=${offset.toFixed(3)}[${nextVideo}]`);
      filterParts.push(`[${audioLabel}][a${idx}]acrossfade=d=${blend.durationSec}:c1=tri:c2=tri[${nextAudio}]`);
      videoLabel = nextVideo;
      audioLabel = nextAudio;
      offset += seg.endSec - seg.startSec - blend.durationSec;
    });
  } else {
    filterParts.push(`${concatInputs.join('')}concat=n=${opts.segments.length}:v=1:a=1[vjoin][ac]`);
  }
  const crop = opts.crop;
  filterParts.push(crop
    ? `[vjoin]crop=trunc(iw*${crop.width.toFixed(4)}/2)*2:trunc(ih*${crop.height.toFixed(4)}/2)*2:trunc(iw*${crop.x.toFixed(4)}):trunc(ih*${crop.y.toFixed(4)}),setsar=1[vc]`
    : '[vjoin]null[vc]');

  if (opts.layout === 'SPLIT_FACECAM_BOTTOM' && opts.facecamCrop) {
    const fc = opts.facecamCrop;
    filterParts.push('[vc]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,split=2[vtop_in][vbot_in]');
    filterParts.push('[vtop_in]split=2[scene][backdrop]');
    filterParts.push('[scene]scale=1080:608:flags=lanczos[scene_fit]');
    filterParts.push('[backdrop]scale=270:288:force_original_aspect_ratio=increase,crop=270:288,boxblur=20:2,eq=brightness=-0.13,scale=1080:1152[scene_background]');
    filterParts.push('[scene_background][scene_fit]overlay=0:(H-h)/2[vtop]');
    filterParts.push(
      `[vbot_in]crop=${fc.width}:${fc.height}:${fc.x}:${fc.y},scale=1080:768:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:768[vbot]`,
    );
    filterParts.push('[vtop][vbot]vstack=inputs=2,setsar=1[vframed]');
  } else if (opts.layout === 'PIP_FACECAM' && opts.facecamCrop) {
    filterParts.push(...pipFilterParts('vc', opts.facecamCrop, 'vframed'));
  } else if (opts.layout === 'TWO_SPEAKER_SPLIT' && opts.speakerFaces && opts.speakerFaces.length >= 2) {
    filterParts.push(...twoSpeakerFilterParts('vc', [opts.speakerFaces[0]!, opts.speakerFaces[1]!], 'vframed'));
  } else if (opts.layout !== 'CENTER_CROP_9_16' || opts.speakerShots) {
    // Preserve the scene when the creator has no verified facecam crop or the faces were not found.
    filterParts.push(...speakerTrackingFilterParts('vc', opts.speakerShots ?? [], 'vframed'));
  } else {
    filterParts.push(
      '[vc]scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920:(iw-1080)/2:(ih-1920)/2,setsar=1[vframed]',
    );
  }
  // Cutaway shots cover the framed picture (so the grade applies to them too); the voice keeps playing.
  let framed = 'vframed';
  (opts.brolls ?? []).forEach((broll, idx) => {
    const at = Math.max(0, broll.atSec).toFixed(3);
    const until = (Math.max(0, broll.atSec) + broll.durationSec).toFixed(3);
    filterParts.push(`movie=${safeFile(broll.file)},trim=duration=${broll.durationSec.toFixed(3)},setpts=PTS-STARTPTS+${at}/TB,` +
      `scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,fps=30,format=yuv420p,setsar=1[broll${idx}]`);
    filterParts.push(`[${framed}][broll${idx}]overlay=eof_action=pass:enable='between(t,${at},${until})'[vb${idx}]`);
    framed = `vb${idx}`;
  });
  const overlay = opts.overlayAssFile ? `,ass='${safeFile(opts.overlayAssFile)}'` : '';
  // Colour and zoom change the picture only: captions are drawn afterwards, so they stay sharp and in place.
  const stickers = opts.stickers ?? [];
  const captioned = stickers.length || opts.progressBar ? 'vcaptioned' : 'vout';
  filterParts.push(`[${framed}]fps=30${opts.videoFilter ? `,${opts.videoFilter},setsar=1` : ''},ass='${escapedAss}'${overlay}[${captioned}]`);
  const stickered = stickers.length ? (opts.progressBar ? 'vstickered' : 'vout') : captioned;
  if (stickers.length) filterParts.push(...stickerFilterParts(captioned, stickered, stickers));
  if (opts.progressBar) filterParts.push(...progressBarFilterParts(stickered, 'vout', opts.progressBar));
  if (opts.voiceFilter) filterParts.push(`[ac]${opts.voiceFilter}[avoice]`);
  let voice = opts.voiceFilter ? 'avoice' : 'ac';
  if (opts.music) {
    // Looped under the whole clip; with ducking it drops while someone speaks (sidechain on the voice).
    filterParts.push(`amovie=${safeFile(opts.music.file)}:loop=0,aresample=48000,${STEREO},volume=${opts.music.volumeDb}dB[mus]`);
    filterParts.push(`[${voice}]${STEREO},asplit=2[vmain][vkey]`);
    filterParts.push(opts.music.duck
      ? '[mus][vkey]sidechaincompress=threshold=0.02:ratio=12:attack=20:release=400[musbed]'
      : '[mus]anull[musbed];[vkey]anullsink');
    filterParts.push('[vmain][musbed]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[amusic]');
    voice = 'amusic';
  }

  const durations = opts.segments.map((s) => Math.max(0.1, s.endSec - s.startSec));
  const overlapSec = blend ? blend.durationSec * (opts.segments.length - 1) : 0;
  const cuesToMix = opts.enableSfx ? (opts.sfxCues ?? buildAutoSfxCuesForCuts(durations)) : [];
  const sfxGraph = buildSfxMixFilterGraph({
    cues: cuesToMix,
    baseAudioLabel: voice,
    outputLabel: 'aout',
    samples: Object.fromEntries(Object.entries(opts.sfxSamples ?? {}).map(([preset, file]) => [preset, safeFile(file!)])),
  });
  filterParts.push(...sfxGraph.filterParts);

  await run(
    'ffmpeg',
    [
      '-y',
      '-protocol_whitelist', 'file',
      '-f', 'mov',
      '-enable_drefs', '0',
      '-i', path.resolve(opts.sourceVideoPath),
      '-filter_complex', filterParts.join(';'),
      '-map', '[vout]',
      '-map', `[${sfxGraph.outputLabel}]`,
      '-c:v', 'libx264',
      // veryfast encodes in about half the time of fast at the same quality setting; files are slightly larger.
      '-preset', 'veryfast',
      '-crf', '20',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-ar', '48000',
      '-movflags', '+faststart',
      path.resolve(opts.outputMp4Path),
    ],
    { cwd: outDir, timeout: 120_000, maxBuffer: 1024 * 1024 },
  );

  const stat = fs.statSync(opts.outputMp4Path);
  const totalDur = durations.reduce((a, b) => a + b, 0) - overlapSec;
  const probe = await run('ffprobe', [
    '-v', 'error', '-show_entries', 'stream=codec_type,width,height,duration',
    '-of', 'json', opts.outputMp4Path,
  ], { timeout: 15_000, maxBuffer: 16_384 });
  const streams = (JSON.parse(probe.stdout) as {
    streams?: { codec_type: string; width?: number; height?: number; duration: string }[];
  }).streams ?? [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  const durationSec = Number(video?.duration);
  if (video?.width !== 1080 || video.height !== 1920 || !Number.isFinite(durationSec) ||
    durationSec <= 0 || Math.abs(durationSec - totalDur) > 0.25) {
    throw new Error('Rendered video does not match the requested clip');
  }
  // The audio must run the whole clip: a truncated track plays as silence after the cut-off.
  if (!audio || !(Math.abs(Number(audio.duration) - durationSec) <= 0.25)) {
    throw new Error('Rendered audio does not cover the whole clip');
  }

  return {
    outputMp4Path: opts.outputMp4Path,
    durationSec: Math.round(durationSec * 100) / 100,
    sizeBytes: stat.size,
    sfxAppliedCount: sfxGraph.appliedCueCount,
    captionCueCount: opts.cues.length,
  };
}
