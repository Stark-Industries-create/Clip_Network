import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import { cpuStepMs, type CaptionBox, type FrameSize } from '@clip-network/clip-engine';

/**
 * Automated QA of a rendered clip (highlight discovery plan, phase D7). One ffmpeg pass measures black
 * frames, silence and loudness; pure checks turn those measurements into issues a reviewer can act on.
 */

export interface TimeSpan {
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface LoudnessSummary {
  integratedLufs: number | null;
  loudnessRangeLu: number | null;
  truePeakDbtp: number | null;
}

export interface ClipQaMeasurements {
  durationSec: number;
  black: TimeSpan[];
  /** Frozen picture (freezedetect); absent on measurements taken before it was added. */
  freeze?: TimeSpan[];
  silence: TimeSpan[];
  loudness: LoudnessSummary;
  /** Word error rate of the burned-in captions against the reference transcript, when both were given. */
  captionWer: number | null;
}

export type QaIssueCode =
  | 'BLACK_START' | 'BLACK_SEGMENT' | 'SILENT_START' | 'SILENT_END' | 'LONG_SILENCE'
  | 'TOO_QUIET' | 'TOO_LOUD' | 'CLIPPING' | 'CAPTION_MISMATCH';

export interface QaIssue {
  code: QaIssueCode;
  severity: 'FIX' | 'REVIEW';
  message: string;
}

export const QA_THRESHOLDS = {
  /** Black that begins before this time counts as the opening frame. */
  blackStartWithinSec: 0.3,
  blackStartMinSec: 0.3,
  blackSegmentMinSec: 1,
  silentStartWithinSec: 0.2,
  silentStartMinSec: 1,
  silentEndMinSec: 1.5,
  longSilenceMinSec: 3,
  minIntegratedLufs: -26,
  maxIntegratedLufs: -8,
  maxTruePeakDbtp: 0,
  maxCaptionWer: 0.3,
  /** Slack when deciding whether a span reaches the clip end (container and filter timing differ slightly). */
  endToleranceSec: 0.1,
} as const;

export type QaThresholds = { [K in keyof typeof QA_THRESHOLDS]: number };

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** Black spans reported by ffmpeg's blackdetect filter. */
export function parseBlackDetect(stderr: string): TimeSpan[] {
  const spans: TimeSpan[] = [];
  const pattern = /black_start:\s*(-?[\d.]+)\s+black_end:\s*(-?[\d.]+)\s+black_duration:\s*(-?[\d.]+)/g;
  for (const match of stderr.matchAll(pattern)) {
    const startSec = Number(match[1]);
    const endSec = Number(match[2]);
    const durationSec = Number(match[3]);
    if ([startSec, endSec, durationSec].every(Number.isFinite)) spans.push({ startSec, endSec, durationSec });
  }
  return spans;
}

/**
 * Frozen spans reported by ffmpeg's freezedetect filter. A freeze still open when the stream ends has no
 * freeze_end line, so it runs to the clip end.
 */
export function parseFreezeDetect(stderr: string, durationSec: number): TimeSpan[] {
  const spans: TimeSpan[] = [];
  let openStart: number | null = null;
  for (const match of stderr.matchAll(/freeze_(start|end):\s*(-?[\d.]+)/g)) {
    const value = Number(match[2]);
    if (!Number.isFinite(value)) continue;
    if (match[1] === 'start') {
      openStart = Math.max(0, value);
    } else if (openStart !== null) {
      spans.push({ startSec: openStart, endSec: value, durationSec: round3(value - openStart) });
      openStart = null;
    }
  }
  if (openStart !== null && durationSec > openStart) {
    spans.push({ startSec: openStart, endSec: durationSec, durationSec: round3(durationSec - openStart) });
  }
  return spans;
}

/** Per-frame boxes of lit pixels reported by ffmpeg's bbox filter (frames with nothing drawn print no line). */
export function parseBboxFrames(stderr: string): CaptionBox[] {
  const boxes: CaptionBox[] = [];
  const pattern = /pts_time:\s*(-?[\d.]+)\s+x1:(\d+)\s+x2:(\d+)\s+y1:(\d+)\s+y2:(\d+)/g;
  for (const match of stderr.matchAll(pattern)) {
    const [atSec, x1, x2, y1, y2] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
    if (x2 >= x1 && y2 >= y1) boxes.push({ atSec, x1, y1, x2, y2 });
  }
  return boxes;
}

/**
 * Silent spans reported by ffmpeg's silencedetect filter. A silence still open when the stream ends has
 * no silence_end line, so it runs to the clip end.
 */
export function parseSilenceDetect(stderr: string, durationSec: number): TimeSpan[] {
  const spans: TimeSpan[] = [];
  let openStart: number | null = null;
  for (const match of stderr.matchAll(/silence_(start|end):\s*(-?[\d.]+)/g)) {
    const value = Number(match[2]);
    if (!Number.isFinite(value)) continue;
    if (match[1] === 'start') {
      openStart = Math.max(0, value);
    } else if (openStart !== null) {
      spans.push({ startSec: openStart, endSec: value, durationSec: round3(value - openStart) });
      openStart = null;
    }
  }
  if (openStart !== null && durationSec > openStart) {
    spans.push({ startSec: openStart, endSec: durationSec, durationSec: round3(durationSec - openStart) });
  }
  return spans;
}

/** Loudness from the final "Summary:" block ffmpeg's ebur128 filter prints (true peak needs peak=true). */
export function parseEbur128Summary(stderr: string): LoudnessSummary {
  const at = stderr.lastIndexOf('Summary:');
  const empty: LoudnessSummary = { integratedLufs: null, loudnessRangeLu: null, truePeakDbtp: null };
  if (at < 0) return empty;
  const summary = stderr.slice(at);
  // Non-finite readings (-inf for a silent track, nan) are reported as null.
  const value = (text: string, pattern: RegExp) => {
    const number = Number(pattern.exec(text)?.[1]);
    return Number.isFinite(number) ? number : null;
  };
  const truePeakAt = summary.indexOf('True peak:');
  return {
    integratedLufs: value(summary, /\bI:\s*(\S+)\s*LUFS/),
    loudnessRangeLu: value(summary, /\bLRA:\s*(\S+)\s*LU\b/),
    truePeakDbtp: truePeakAt < 0 ? null : value(summary.slice(truePeakAt), /\bPeak:\s*(\S+)\s*dBFS/),
  };
}

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

/**
 * Word error rate: word-level edit distance divided by the number of reference words, after lowercasing
 * and keeping only letters, combining marks and digits (so Devanagari vowel signs stay inside their word).
 */
export function wordErrorRate(reference: string, hypothesis: string): number {
  const ref = words(reference);
  const hyp = words(hypothesis);
  if (ref.length === 0) return hyp.length === 0 ? 0 : 1;
  let previous = Array.from({ length: hyp.length + 1 }, (_, j) => j);
  for (let i = 1; i <= ref.length; i++) {
    const current = [i];
    for (let j = 1; j <= hyp.length; j++) {
      const substitution = previous[j - 1]! + (ref[i - 1] === hyp[j - 1] ? 0 : 1);
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, substitution);
    }
    previous = current;
  }
  return previous[hyp.length]! / ref.length;
}

const seconds = (value: number) => `${round3(value).toFixed(1)}s`;

/** Turn measurements into reviewer-facing issues. Pure: the same measurements always give the same issues. */
export function assessClipQa(measurements: ClipQaMeasurements, thresholds: QaThresholds = QA_THRESHOLDS): QaIssue[] {
  const issues: QaIssue[] = [];
  const { durationSec, black, silence, loudness, captionWer } = measurements;

  let opensBlack = false;
  for (const span of black) {
    if (span.startSec < thresholds.blackStartWithinSec && span.durationSec >= thresholds.blackStartMinSec) {
      if (!opensBlack) {
        issues.push({ code: 'BLACK_START', severity: 'FIX', message: 'The clip opens on a black frame.' });
        opensBlack = true;
      }
    } else if (span.durationSec >= thresholds.blackSegmentMinSec) {
      issues.push({ code: 'BLACK_SEGMENT', severity: 'FIX',
        message: `The picture goes black for ${seconds(span.durationSec)} at ${seconds(span.startSec)}.` });
    }
  }

  for (const span of silence) {
    const reachesEnd = span.endSec >= durationSec - thresholds.endToleranceSec;
    if (span.startSec <= thresholds.silentStartWithinSec && span.durationSec >= thresholds.silentStartMinSec) {
      issues.push({ code: 'SILENT_START', severity: 'FIX', message: `The clip opens with ${seconds(span.durationSec)} of silence.` });
    } else if (reachesEnd && span.durationSec >= thresholds.silentEndMinSec) {
      issues.push({ code: 'SILENT_END', severity: 'FIX', message: `The clip ends with ${seconds(span.durationSec)} of silence.` });
    } else if (span.durationSec >= thresholds.longSilenceMinSec) {
      issues.push({ code: 'LONG_SILENCE', severity: 'REVIEW',
        message: `There is ${seconds(span.durationSec)} of silence at ${seconds(span.startSec)}.` });
    }
  }

  if (loudness.integratedLufs !== null) {
    if (loudness.integratedLufs < thresholds.minIntegratedLufs) {
      issues.push({ code: 'TOO_QUIET', severity: 'FIX', message: `The audio is too quiet (${loudness.integratedLufs} LUFS).` });
    } else if (loudness.integratedLufs > thresholds.maxIntegratedLufs) {
      issues.push({ code: 'TOO_LOUD', severity: 'FIX', message: `The audio is too loud (${loudness.integratedLufs} LUFS).` });
    }
  }
  if (loudness.truePeakDbtp !== null && loudness.truePeakDbtp > thresholds.maxTruePeakDbtp) {
    issues.push({ code: 'CLIPPING', severity: 'FIX', message: `The audio clips (true peak ${loudness.truePeakDbtp} dBTP).` });
  }
  if (captionWer !== null && captionWer > thresholds.maxCaptionWer) {
    issues.push({ code: 'CAPTION_MISMATCH', severity: 'REVIEW',
      message: `The captions differ from the transcript (${Math.round(captionWer * 100)}% of words).` });
  }
  return issues;
}

/**
 * Dead time at the clip's edges that a trim fixes: black or silence from the very start, silence (or black)
 * running to the very end. Returns how much to cut from each end, keeping a little margin so the cut lands
 * just inside the dead part, or null when nothing worth trimming was found or the clip would get too short.
 */
export function deadEdges(m: ClipQaMeasurements, minKeepSec = 5): { leadSec: number; tailSec: number } | null {
  const atStart = [...m.black.filter((s) => s.startSec <= 0.3 && s.durationSec >= 0.3), ...m.silence.filter((s) => s.startSec <= 0.2 && s.durationSec >= 1)];
  const atEnd = [...m.silence.filter((s) => s.endSec >= m.durationSec - 0.1 && s.durationSec >= 1.5),
    ...m.black.filter((s) => s.endSec >= m.durationSec - 0.1 && s.durationSec >= 0.5)];
  const lead = Math.max(0, ...atStart.map((s) => s.endSec - 0.15));
  const tail = Math.max(0, ...atEnd.map((s) => m.durationSec - s.startSec - 0.3));
  if (lead < 0.3 && tail < 0.5) return null;
  if (m.durationSec - lead - tail < minKeepSec) return null;
  const round = (n: number) => Math.round(n * 100) / 100;
  return { leadSec: round(lead), tailSec: round(tail) };
}

export interface RunClipQaOptions {
  durationSec: number;
  referenceText?: string;
  captionText?: string;
  ffmpegPath?: string;
  timeoutMs?: number;
}

/** Measure a rendered clip with one ffmpeg pass and assess it. */
export async function runClipQa(filePath: string, options: RunClipQaOptions): Promise<{ measurements: ClipQaMeasurements; issues: QaIssue[] }> {
  const ffmpeg = options.ffmpegPath ?? (process.env['FFMPEG_PATH'] || 'ffmpeg');
  let stderr: string;
  try {
    ({ stderr } = await promisify(execFile)(ffmpeg, [
      '-hide_banner', '-nostats', '-i', filePath,
      // freezedetect at its default noise floor; 2 s keeps a held reaction from counting as a stall.
      '-vf', 'blackdetect=d=0.3:pix_th=0.10,freezedetect=n=-60dB:d=2',
      '-af', 'silencedetect=n=-45dB:d=1,ebur128=peak=true',
      '-f', 'null', '-',
    ], { timeout: options.timeoutMs ?? cpuStepMs(120_000), maxBuffer: 64 * 1024 * 1024, windowsHide: true }));
  } catch (error) {
    // execFile errors repeat the full command line; keep only the file name and ffmpeg's last stderr line.
    const failure = error as { code?: unknown; killed?: unknown; stderr?: unknown };
    const name = basename(filePath);
    const last = typeof failure.stderr === 'string' ? failure.stderr.trim().split(/\r?\n/).at(-1) ?? '' : '';
    const reason = failure.killed ? 'timed out' : (last.split(filePath).join(name).slice(0, 200) || `exit code ${String(failure.code ?? 'unknown')}`);
    throw new Error(`Clip QA could not measure ${name}: ${reason}`);
  }
  // A moment picked for its loud reactions has no transcript until its captions are made: nothing to compare with.
  const captionWer = options.referenceText !== undefined && options.captionText !== undefined && words(options.referenceText).length > 0
    ? wordErrorRate(options.referenceText, options.captionText) : null;
  const measurements: ClipQaMeasurements = {
    durationSec: options.durationSec,
    black: parseBlackDetect(stderr),
    freeze: parseFreezeDetect(stderr, options.durationSec),
    silence: parseSilenceDetect(stderr, options.durationSec),
    loudness: parseEbur128Summary(stderr),
    captionWer,
  };
  return { measurements, issues: assessClipQa(measurements) };
}

/** Seconds between the frames sampled for caption boxes. */
export const CAPTION_SAMPLE_SEC = 0.5;

/**
 * Where the clip's captions are drawn: libass renders the same caption files the clip used onto a blank frame,
 * two frames a second, and ffmpeg's bbox filter reports the lit box in each. Reads the files, not the video, so
 * captions are found exactly even over a bright picture. Sticker images are not caption files and are not included.
 */
export async function measureCaptionBoxes(assFiles: readonly string[], options: {
  cwd: string; frame: FrameSize; durationSec: number; ffmpegPath?: string; timeoutMs?: number;
}): Promise<CaptionBox[]> {
  if (assFiles.length === 0) return [];
  const ffmpeg = options.ffmpegPath ?? (process.env['FFMPEG_PATH'] || 'ffmpeg');
  // Plain file names inside cwd, as the renderer uses them: no quoting or path escaping inside the filter.
  if (assFiles.some((file) => !/^[\w.-]+$/.test(file))) throw new Error('Caption file names must be plain names inside the render folder');
  const { width, height } = options.frame;
  const rate = 1 / CAPTION_SAMPLE_SEC;
  const { stderr } = await promisify(execFile)(ffmpeg, [
    '-hide_banner', '-nostats', '-f', 'lavfi',
    '-i', `color=c=black:s=${width}x${height}:r=${rate}:d=${Math.max(0.1, options.durationSec).toFixed(2)}`,
    '-vf', `${assFiles.map((file) => `ass='${file}'`).join(',')},bbox=min_val=48`,
    '-f', 'null', '-',
  ], { cwd: options.cwd, timeout: options.timeoutMs ?? cpuStepMs(60_000), maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  return parseBboxFrames(stderr);
}
