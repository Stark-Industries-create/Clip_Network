import { BUNDLED_CAPTION_FONTS, recordingLanguage } from '@clip-network/shared';
import type { SourceTranscript } from './source-automation.js';
import { ORIGINAL_REMOVED_MESSAGE } from './media-errors.js';
import { depthPictures, depthWordsModel } from './depth-words.js';
import { motionInsert } from './motion.js';
import { signalTitle, signalSound, signalInserts } from './signal.js';
import { studioSamples } from './studio-audio.js';
import { detectVisuals, episodeInserts, visualWindow } from './context-media.js';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { ClipJob, Prisma, PrismaClient } from '@prisma/client';
import {
  assTime, canvasFits, canvasPictureFilter, chooseWordCards, hideCaptionsDuring, withCanvas, wordCardBlurFilter, type WordCard,
  alignTranscriptToSpeechWindows, buildLutCube, buildStyledAss, buildWordSyncedAss, chooseDepthWords, choosePunchIns, colorFilter, LUT_FILE_NAME,
  containsDevanagari, coordinateEmphasis, withScriptFonts, DEVANAGARI_CAPTION_FONT, planEditTimeline, planSoundDesign, planZoomRhythm, impactShakeFilter, punchInFilter, punchShotStarts, buildEditPlan, mapRetentionRisk, MIX_LEVEL_FILES, thumbnailSeekSec, parseLoudnessLog, reviewEdit, reviewFinishedRender, reviewMusicLevel, zoomShotsFilter, renderVerticalShortWithSfx, SFX_PRESETS, voiceFilter,
  buildTemplateAss, mapTime, partOffsets, remapShots, statCardsFor, TEMPLATE_ASS_FILE, TRANSITION_SEC, XFADE_NAMES,
  redPodcastShots, redPodcastSound, soloShots, contextSound, planSequence, sequenceShots, sequenceSound, monoPunchFilter, punchShotRanges,
  chooseStickers, STICKER_CODES, atHeight, BOTTOM_CAPTION_MARGIN_V, isLandscape, refitAss, wideSceneHeight, VERTICAL_FRAME, type FrameSize, type EditCheck, type EditTimeline, type OverlayText, type RetentionRisk, type SfxCue, type SoundEvent, type StatCard, type StickerOverlay, type TimedSpeechCue, type TimeRange,
  cpuStepMs, type RenderVerticalClipOptions,
} from '@clip-network/clip-engine';
import {
  CreateCreatorRequestSchema, CropBoxSchema, frameSizeOf, shotsForFrame, type CaptionStyleId, type OutputFormat, type CropBox, type EditingStyleSpec, type LayoutMode, type SfxPresetId, type TextBox,
} from '@clip-network/shared';
import { checkFootageLogos, fetchBroll, fetchLibraryAudio, planPauseCuts, type BrollInsert } from './media-plan.js';
import type { SeenLogo } from '../../integrations/logo-vision.js';
import { ensureOriginalVersion, readVersionSpec, type VersionTiming } from './version-spec.js';
import { editQualitySnapshot } from './edit-quality.js';
import { styleForClip } from './editing-styles.js';
import { emitEngineEvent } from '../events.js';
import { planOf, refundClipQuota } from '../../billing-period.js';
import { standardFileArgs, standardKeyOf } from '../../services/hd-clips.js';
import { WATERMARK_PNG } from '../../services/watermark.js';
import { buildTenantClipObjectKey, createPresignedS3Url, listObjectKeys, type S3StorageConfig } from '../../integrations/storage.js';
import { timeCaptionWords } from './caption-alignment.js';
import { transcribeSpeech } from './speech-timing.js';
import { CAPTION_SAMPLE_SEC, deadEdges, measureCaptionBoxes, runClipQa } from './clip-qa.js';

/** Finished-clip QA runs when CLIP_QA_ENABLED=true (set in the worker image, Dockerfile.api). */
export function clipQaEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env['CLIP_QA_ENABLED']?.trim().toLowerCase() === 'true';
}

/** Logged on a clip whose dead edges QA trimmed, so it is trimmed at most once. */
export const AUTO_TRIM_LOG = 'Trimmed dead air or black frames at the edges after the quality check';

/** QA found black frames or silence at the clip's edges: render again with these seconds cut from each end. */
export class DeadEdgesError extends Error {
  constructor(readonly leadSec: number, readonly tailSec: number) {
    super('Dead edges found by the quality check');
  }
}

/** Clip-relative timings (SFX cues, speaker turns) after cutting `leadSec` from the start; items outside are dropped. */
export function shiftClipTimings(json: string, leadSec: number, durationSec: number) {
  const items = JSON.parse(json) as Record<string, unknown>[];
  return JSON.stringify(items.flatMap((item) => {
    if (typeof item['atSec'] === 'number') {
      const atSec = item['atSec'] - leadSec;
      return atSec >= 0 && atSec < durationSec ? [{ ...item, atSec }] : [];
    }
    if (typeof item['start'] === 'number' && typeof item['end'] === 'number') {
      const start = Math.max(0, item['start'] - leadSec);
      const end = Math.min(durationSec, item['end'] - leadSec);
      return end > start ? [{ ...item, start, end }] : [];
    }
    return [item];
  }));
}
import { downloadHlsSection, downloadMp4Section, cutHlsSection, isHlsMediaUrl, isYouTubeMediaUrl, LONG_STREAM_SEARCH, sectionMuxArgs } from './fast-section.js';
import { recordStages } from '../../services/stage-stats.js';
import { retitleFromSpeech } from './clip-titles.js';
import { downloadFailureMessage, failureSummary, isOutOfResources, isTemporaryDownloadFailure, isTemporaryRenderFailure, isTimedOut, SectionSoundError, renderRetryWaitMs } from './render-failures.js';
import {
  isProxyConnectionFailure, isYouTubeBlocked, noteProxyConnectionFailure, noteYouTubeBlocked, YOUTUBE_RETRY_AFTER_BLOCK_MS, youTubeAccessArgs,
  youTubeProxied,
} from './yt-dlp-access.js';
import { fetchLiveSection, NotLiveError } from './live-fetch.js';

export const MAX_SOURCE_BYTES = 250 * 1024 * 1024;

/** Why a render stopped when the recording's section could not be fetched: framing has no part in it. */
export const SECTION_DOWNLOAD_FAILURE = 'Could not download this section of the recording. Check that it is still available.';
/**
 * Largest video a person may upload. Files above MAX_SOURCE_BYTES are never downloaded whole: the analyzer
 * streams only their audio and each render cuts only its clip's part (cutStoredSection).
 */
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;
/** Lead-in kept before a clip cut from a large stored upload. */
const STORED_SECTION_PAD_SEC = 1;

/** Size of a stored object in bytes, or 0 when storage does not say. */
/** An upload stored as one file, as opposed to a recording stored in parts. */
const isUploadedOriginal = (key: string) => key.startsWith('workspaces/') && key.includes('/sources/') && key.endsWith('/source.mp4');

/** Whether a stored original has been removed (media-retention.ts), as opposed to storage not answering. */
async function originalGone(storage: S3StorageConfig, key: string) {
  const response = await fetch(createPresignedS3Url({ config: storage, method: 'HEAD', objectKey: key }), {
    method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  return response.status === 404;
}

async function storedSize(storage: S3StorageConfig, key: string) {
  const response = await fetch(createPresignedS3Url({ config: storage, method: 'HEAD', objectKey: key }), {
    method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error('Source video upload is missing');
  return Number(response.headers.get('content-length')) || 0;
}

/**
 * Only [fromSec, toSec] (recording seconds) of a large stored upload that starts at `fileStartSec`: ffmpeg reads
 * the file from storage with ranged requests and re-encodes just that part, so the cut lands exactly where asked
 * (a stream copy would start at the keyframe before it). Returns where the written file starts in the recording.
 */
export async function cutStoredSection(storage: S3StorageConfig, key: string, fileStartSec: number, fromSec: number, toSec: number,
  target: string, directory: string) {
  const from = Math.max(fileStartSec, fromSec - STORED_SECTION_PAD_SEC);
  const url = createPresignedS3Url({ config: storage, method: 'GET', objectKey: key, expiresSec: 3600 });
  await promisify(execFile)('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
    '-ss', (from - fileStartSec).toFixed(3), '-i', url, '-t', (toSec + 1 - from).toFixed(3),
    '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '16', '-c:a', 'aac', '-b:a', '192k', target],
  { cwd: directory, timeout: cpuStepMs(300_000), maxBuffer: 256 * 1024 });
  return from;
}
/**
 * How long a render holds its clip without a heartbeat. Kept short so a worker that was stopped or crashed
 * frees the workspace's job slot within minutes (on a one-job plan nothing else runs until then).
 */
export const RENDER_LEASE_MS = 3 * 60_000;
/** A running render renews its lease this often, so a long render is never mistaken for a crashed one. */
export const RENDER_HEARTBEAT_MS = 60_000;
/** Claims a clip may use before a render that keeps dying (crash, out of memory) is given up as FAILED. */
export const MAX_RENDER_ATTEMPTS = 3;
const EXHAUSTED_MESSAGE = 'Rendering stopped responding several times. Review the source and retry.';

/**
 * A clip made while the broadcast was live, rendered after it ended but before YouTube finished the replay: neither
 * the live playlist nor the replay serves its section yet. The render waits REPLAY_WAIT_MS and tries again without
 * using up a claim, for at most REPLAY_WAIT_LIMIT_MS after the clip was made.
 */
export class ReplayPendingError extends Error {}
export const REPLAY_WAIT_MS = 10 * 60_000;
export const REPLAY_WAIT_LIMIT_MS = 48 * 3600_000;
const REPLAY_WAIT_LOG = 'Waiting for the platform to finish the replay before rendering';
const ABANDONED_MESSAGE = 'Rendering stopped responding. Retry the clip.';

const warnedCauses = new Set<string>();

/**
 * Optional framing helpers fall back to the wide shot when they fail. Say why once per process and
 * cause (a missing model or Python package fails every render the same way), with the error message.
 */
function warnOnce(helper: string, error: unknown) {
  const failure = error as { code?: unknown; stderr?: unknown; message?: unknown };
  // execFile errors repeat the whole command line (with this render's temp directory); the tool's own
  // last stderr line and exit code are the cause.
  const stderr = typeof failure.stderr === 'string' ? failure.stderr.trim().split(/\r?\n/).at(-1) ?? '' : '';
  const message = (stderr || (error instanceof Error ? error.message : String(error)))
    .replace(/\s+/g, ' ').replace(/[^\s'"]*clip-network-[^\s'"]*/g, '<tmp>').slice(0, 300);
  const key = `${helper}:${String(failure.code ?? '')}:${message.slice(0, 120)}`;
  if (warnedCauses.has(key)) return;
  warnedCauses.add(key);
  console.warn(`${helper} unavailable; rendering with the full source in view`, failure.code ?? '', message);
}

async function detectFacecam(source: string, startSec: number, endSec: number) {
  const model = process.env['FACECAM_YUNET_MODEL']?.trim();
  if (!model) return undefined;
  try {
    const script = fileURLToPath(new URL('../../../scripts/detect-facecam.py', import.meta.url));
    const { stdout } = await promisify(execFile)(process.env['YOUTUBE_SOURCE_PYTHON'] || 'python3',
      [script, model, source, String(startSec), String(endSec)], { timeout: cpuStepMs(35_000), maxBuffer: 512 * 1024 });
    return CreateCreatorRequestSchema.shape.facecamCrop.parse(JSON.parse(stdout) ?? undefined);
  } catch (error) {
    // Unavailable inference keeps the full source in view.
    warnOnce('Facecam detection', error);
    return undefined;
  }
}

/** Puts a clip's posts that have not gone out back in review: they keep their time and go out once it is approved. */
export async function holdScheduledPosts(tx: Prisma.TransactionClient, clipId: string) {
  await tx.publishPost.updateMany({
    where: { clipJobId: clipId, status: 'SCHEDULED', externalPostId: null }, data: { status: 'AWAITING_APPROVAL' },
  });
}

export async function refreshSourceStatus(tx: Prisma.TransactionClient, clip: ClipJob, fallback: string) {
  if (!clip.sourceVideoId) {
    await tx.channelVideo.updateMany({ where: { workspaceId: clip.workspaceId, clipJobId: clip.id }, data: { detectionStatus: fallback } });
    return;
  }
  // A recording queued for another analysis (a first pass's second run, or "Make more clips") is DETECTED with no
  // clip job while its earlier clips still render. Keep it so: PROCESSING or CLIPPED here would drop it from the
  // analysis queue (and break the lease of an analysis already running), so the rest would never be clipped.
  const source = await tx.channelVideo.findUnique({ where: { id: clip.sourceVideoId }, select: { detectionStatus: true, clipJobId: true } });
  // A broadcast still live (or just ended and not yet a replay) keeps its state: the channel monitor moves it on when
  // the stream ends, and the final pass on the replay needs it to stay out of PROCESSING and CLIPPED until then. Only
  // firstClipReadyAt is written for a live clip (by the render itself).
  if (source?.detectionStatus === 'LIVE' || source?.detectionStatus === 'FINALIZING') return;
  const queued = source?.detectionStatus === 'DETECTED' && !source.clipJobId;
  // Serialize sibling completions before reading their combined state.
  await tx.channelVideo.update({ where: { id: clip.sourceVideoId }, data: { detectionStatus: queued ? 'DETECTED' : 'PROCESSING' } });
  // A clip stopped before it was made is a moment again (cancelClip), so it no longer counts.
  const jobs = await tx.clipJob.findMany({
    where: { sourceVideoId: clip.sourceVideoId, NOT: { executionStatus: 'CANCELLED', archivedAt: { not: null } } }, select: { executionStatus: true },
  });
  const pending = jobs.some(job => ['QUEUED', 'RUNNING', 'PENDING'].includes(job.executionStatus));
  if (pending || queued) return;
  if (!jobs.length) {
    await tx.channelVideo.update({ where: { id: clip.sourceVideoId }, data: { detectionStatus: 'MOMENTS_READY' } });
    return;
  }
  await tx.channelVideo.updateMany({ where: { id: clip.sourceVideoId, allClipsReadyAt: null }, data: { allClipsReadyAt: new Date() } });
  const failed = jobs.some(job => job.executionStatus !== 'COMPLETED');
  await tx.channelVideo.update({ where: { id: clip.sourceVideoId }, data: { detectionStatus: failed ? 'NEEDS_REVIEW' : 'CLIPPED' } });
}

const fontChecks = new Map<string, Promise<boolean | null>>();

/**
 * A display font from deploy/caption-fonts that the style uses but fontconfig does not have, so libass would quietly
 * fall back to another face. Null when every font is there, or when fontconfig is missing (a developer machine).
 */
export async function missingDisplayFont(look: EditingStyleSpec | null) {
  const fonts = [look?.captions.font, look?.captions.accent?.font].filter(f => f && BUNDLED_CAPTION_FONTS.includes(f));
  for (const font of new Set(fonts)) {
    if (await hasCaptionFont(font!, 'en') === false) return `The ${font} caption font is not installed in the render image (deploy/caption-fonts).`;
  }
  return null;
}

/**
 * Whether fontconfig (which libass uses on Linux) has the named family for a language. Returns null
 * when fontconfig is not installed, for example on a developer machine, so the check never blocks there.
 */
export function hasCaptionFont(family: string, lang: string) {
  const key = `${family}:${lang}`;
  if (!fontChecks.has(key)) {
    fontChecks.set(key, promisify(execFile)('fc-list', [`:lang=${lang}`, 'family'], { timeout: 10_000 })
      .then(({ stdout }) => stdout.split(/\r?\n/).some(line => line.split(',').some(name => name.trim() === family)))
      .catch((error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? null : false)));
  }
  return fontChecks.get(key)!;
}

/**
 * Bottom margin of a caption under the letterboxed wide shot: 236 px below the scene, in the blurred band, and never
 * closer than 24 px to the frame's edge. On a tall frame it stays at least as high as bottom captions, above the
 * Shorts title (BOTTOM_CAPTION_MARGIN_V), even if a two-line caption then touches the wide picture's lower edge.
 */
export function wideCaptionMarginV(frame: FrameSize = VERTICAL_FRAME, wideScale = 1) {
  const inBand = Math.max(24, Math.round((frame.height - wideSceneHeight(frame, wideScale)) / 2) - 236);
  return frame.height / frame.width >= 1.7 ? Math.max(inBand, atHeight(BOTTOM_CAPTION_MARGIN_V, frame)) : inBand;
}

/** How much larger a reframing style shows the wide picture between close-ups (its sides cut by a tenth, so side facecams stay). */
export const REFRAME_WIDE_SCALE = 1.25;

/**
 * The wide picture's scale for a clip: a style that reframes on every phrase shows a talk or IRL clip's wide shots
 * larger, so they are not a third of the frame between blurred bands. So is an automatic clip of a game or a screen
 * with no webcam to split off, in any style; only a tenth of each side goes, as its HUD sits at the edges.
 * Picture-in-picture and landscape frames have their own layouts. Shared with the editor preview.
 */
export function reframeWideScale(input: {
  rhythm: string | undefined; contentType: string; frame: FrameSize; letterboxed: boolean; pip: boolean;
  /** Where the outermost faces sit (0-1 of the width, speaker framing's `extent`); null when framing saw no face,
   *  undefined when there is no framing to go by. */
  people?: readonly [number, number] | null | undefined;
}) {
  if (!input.letterboxed || input.pip || isLandscape(input.frame)) return 1;
  if (input.contentType !== 'GAMEPLAY' && !(input.rhythm && input.rhythm !== 'OFF')) return 1;
  // Nobody known to be on screen yet: enlarging could cut someone at the edge, so the whole picture stays.
  if (input.people === undefined) return 1;
  if (input.people === null) return REFRAME_WIDE_SCALE;
  return Math.min(REFRAME_WIDE_SCALE, peopleScale(input.people));
}

/** Space kept beside the outermost faces (0-1 of the width): shoulders and arms reach past the face box. */
const PEOPLE_MARGIN = 0.05;

/** The largest scale whose kept width still holds every face with its margin; 1 when they fill the picture. */
function peopleScale([left, right]: readonly [number, number]) {
  const span = Math.min(1, right - left + 2 * PEOPLE_MARGIN);
  return span <= 0 ? REFRAME_WIDE_SCALE : Math.max(1, Math.floor(100 / span) / 100);
}

/**
 * Where the enlarged wide picture is cut (0 keeps the left edge, 0.5 cuts both sides equally, 1 keeps the right
 * edge): centred on the people, as far as the picture allows. Shared with the editor preview.
 */
export function wideFocusX(scale: number, people: readonly [number, number] | null | undefined) {
  if (scale <= 1 || !people) return 0.5;
  const kept = 1 / scale;
  const centre = Math.min(1 - kept / 2, Math.max(kept / 2, (people[0] + people[1]) / 2));
  return Math.round(((centre - kept / 2) / (1 - kept)) * 1000) / 1000;
}
/**
 * Whether a wide retry keeps one steady crop instead of the whole recording between blurred bands. A wide retry
 * (framingMode WIDE, after a failed render) drops the moving speaker shots and the facecam, but an automatic talk
 * or IRL clip still fills the vertical frame; gameplay keeps its whole picture (its HUD sits at the edges).
 */
export function wideRetryCrops(
  clip: Pick<ClipJob, 'framingMode' | 'automationSourceKey' | 'contentType'>,
  input: { framedOtherwise: boolean; frame: FrameSize },
) {
  return clip.framingMode === 'WIDE' && Boolean(clip.automationSourceKey) && clip.contentType !== 'GAMEPLAY'
    && !input.framedOtherwise && !isLandscape(input.frame);
}

/**
 * The steady crop of a wide retry: the frame's shape at full height, centred on the people the speaker framing
 * found (the middle when it found none), kept inside the picture. `sourceAspect` is the recording's width over height.
 */
export function steadyPeopleCrop(people: readonly [number, number] | null | undefined, sourceAspect: number, frame: FrameSize = VERTICAL_FRAME): CropBox {
  const aspect = Number.isFinite(sourceAspect) && sourceAspect > 0 ? sourceAspect : 16 / 9;
  const width = Math.min(1, Math.max(0.2, (frame.width / frame.height) / aspect));
  const centre = people ? (people[0] + people[1]) / 2 : 0.5;
  const x = Math.min(1 - width, Math.max(0, centre - width / 2));
  return { x: Math.round(x * 1000) / 1000, y: 0, width: Math.round(width * 1000) / 1000, height: 1 };
}

/** The recording's width over height; 16:9 when it cannot be read. */
async function sourceAspect(source: string) {
  try {
    const { stdout } = await promisify(execFile)('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
      'stream=width,height', '-of', 'csv=p=0:s=x', source], { timeout: 15_000 });
    const [width, height] = stdout.trim().split('x').map(Number);
    return width && height ? width / height : 16 / 9;
  } catch {
    return 16 / 9;
  }
}

const NEWLINE = '\n';

/** When a framing shot is on screen, and whether it stacks two people (`with`, the second one). */
type SceneShot = { start: number; end: number; with?: number };

function assSeconds(value: string) {
  const [h, m, s] = value.split(':');
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
}

/**
 * In a 1080x1920 frame the letterboxed 16:9 scene spans y=656..1264, which is where faces are. A
 * caption shown while the wide shot is on screen is lifted off the faces into the blurred band below
 * (event-level MarginV). Captions during a speaker close-up keep the style's position; while two people are stacked
 * they sit on the seam between them.
 */
export function placeCaptionsOutsideScene(ass: string, shots: readonly SceneShot[], frame: FrameSize = VERTICAL_FRAME,
  options: { wideScale?: number; realign?: boolean } = {}) {
  const wideMarginV = wideCaptionMarginV(frame, options.wideScale ?? 1);
  return ass.split(NEWLINE).map((line) => {
    const match = /^Dialogue: (\d+),([^,]+),([^,]+),([^,]*),([^,]*),(\d+),(\d+),(\d+),([^,]*),/.exec(line);
    if (!match) return line;
    const middle = (assSeconds(match[2]!) + assSeconds(match[3]!)) / 2;
    const shot = shots.find(({ start, end }) => middle >= start && middle < end);
    if (shot && shot.with === undefined) return line;
    const marginV = shot ? atHeight(SEAM_CAPTION_MARGIN_V, frame) : wideMarginV;
    // A middle caption is bottom-aligned for the wide shot, so its margin puts it in the band below the picture.
    return line.replace(match[0], `Dialogue: ${match[1]},${match[2]},${match[3]},${match[4]},${match[5]},${match[6]},${match[7]},${marginV},${match[9]},${options.realign ? '{\\an2}' : ''}`);
  }).join(NEWLINE);
}

/** Bottom of a bottom-aligned caption in the two-speaker split: it straddles the seam between the faces. */
const SEAM_CAPTION_MARGIN_V = 880;
/** The same over a facecam split, whose lower panel is 768 of 1920 high: the caption sits just above the streamer's face. */
const FACECAM_CAPTION_MARGIN_V = 760;

/** In a split, bottom captions sit on the seam so they cover no face; `realign` brings middle ones down to a margin. */
export function placeCaptionsAtSeam(ass: string, frame: FrameSize = VERTICAL_FRAME, options: { marginV?: number; realign?: boolean } = {}) {
  const marginV = atHeight(options.marginV ?? SEAM_CAPTION_MARGIN_V, frame);
  return ass.split(NEWLINE).map((line) => {
    const match = /^Dialogue: (\d+),([^,]+),([^,]+),([^,]*),([^,]*),(\d+),(\d+),(\d+),([^,]*),/.exec(line);
    if (!match) return line;
    return line.replace(match[0], `Dialogue: ${match[1]},${match[2]},${match[3]},${match[4]},${match[5]},${match[6]},${match[7]},${marginV},${match[9]},${options.realign ? '{\\an2}' : ''}`);
  }).join(NEWLINE);
}

/** How a clip's captions are drawn and where they sit: what the render decides from its style, layout and framing. */
export interface CaptionScene {
  look: EditingStyleSpec | null;
  captionStyle: CaptionStyleId;
  keywords: readonly string[];
  /** Colour emoji are drawn as stickers beside the captions, so the caption text leaves them out. */
  stickers: boolean;
  /** The two-speaker split with both faces found: bottom captions sit on the seam. */
  split: boolean;
  /** The game above and the facecam below: bottom and middle captions sit just above the facecam. */
  facecamSplit?: boolean | undefined;
  /** The 16:9 scene is letterboxed in the wide shot: bottom captions move below it. */
  letterboxed: boolean;
  /** Speaker close-ups and stacked pairs (clip seconds); a caption during a close-up keeps the style's position. */
  speakerShots: readonly SceneShot[];
  /** Size of the finished picture; 1080x1920 when absent. */
  frame?: FrameSize | undefined;
  /** How much larger the wide picture is shown (reframeWideScale); 1 when absent. */
  wideScale?: number | undefined;
  /** The picture stands in a card on a canvas (sceneCanvas): captions keep to the space below it. */
  canvas?: boolean | undefined;
}

/** Whether the look's canvas is used for this clip: see canvasFits. */
export function sceneCanvas(look: EditingStyleSpec | null | undefined, framing: { split: boolean; facecam: boolean }, frame: FrameSize = VERTICAL_FRAME) {
  return !!look?.templates?.canvas && canvasFits({ ...framing, captionPosition: look.captions.position }, frame);
}

/**
 * The captions as drawn into the picture: silent while a word card has the frame, and with the canvas and its title under
 * them. The captions kept with the clip stay as they are. Shared with the editor preview.
 */
export function dressCaptions(ass: string, look: EditingStyleSpec | null | undefined,
  dress: { wordCards: readonly WordCard[]; canvas: boolean; title: string; keywords: readonly string[] }) {
  const quiet = hideCaptionsDuring(ass, dress.wordCards, assTime);
  return look?.templates?.canvas && dress.canvas
    ? withCanvas(quiet, look.templates.canvas, { title: dress.title, captions: look.captions, keywords: dress.keywords }) : quiet;
}

/**
 * Whether the frame is the two-speaker split, or a letterboxed wide shot (neither for a crop box or a facecam
 * split). A landscape frame shows the recording as it is: neither.
 */
export function captionFrame(clip: Pick<ClipJob, 'layout' | 'automationSourceKey'>,
  framing: { cropped: boolean; facecam: boolean; speakerFaces: number }, frame: FrameSize = VERTICAL_FRAME) {
  if (isLandscape(frame)) return { split: false, facecamSplit: false, letterboxed: false };
  const split = clip.layout === 'TWO_SPEAKER_SPLIT' && framing.speakerFaces === 2;
  // Picture-in-picture shows the whole scene with the facecam above it, so captions go below the scene too.
  const pip = clip.layout === 'PIP_FACECAM' && framing.facecam && !framing.cropped;
  const letterboxed = pip || (!framing.cropped && !framing.facecam && !split &&
    (clip.layout !== 'CENTER_CROP_9_16' || clip.automationSourceKey !== null));
  return { split, facecamSplit: clip.layout === 'SPLIT_FACECAM_BOTTOM' && framing.facecam && !framing.cropped, letterboxed };
}

/**
 * Moves captions off the faces. Bottom and middle captions sit on the seam of the split; over a wide picture,
 * where middle ones would land on the faces, both move below it. Top captions already sit above it.
 */
export function placeClipCaptions(ass: string, scene: Pick<CaptionScene, 'look' | 'split' | 'facecamSplit' | 'letterboxed' | 'speakerShots' | 'frame' | 'wideScale' | 'canvas'>) {
  const bottom = !scene.look || scene.look.captions.position === 'BOTTOM';
  const middle = scene.look?.captions.position === 'MIDDLE';
  // A captions file kept from an earlier render may be written for another frame.
  const fitted = refitAss(ass, scene.frame ?? VERTICAL_FRAME);
  if (scene.canvas) return withScriptFonts(fitted);
  return withScriptFonts(scene.split && (bottom || middle) ? placeCaptionsAtSeam(fitted, scene.frame)
    : scene.facecamSplit && (bottom || middle)
      ? placeCaptionsAtSeam(fitted, scene.frame, { marginV: FACECAM_CAPTION_MARGIN_V, realign: middle })
    : scene.letterboxed && (bottom || middle)
      ? placeCaptionsOutsideScene(fitted, scene.speakerShots, scene.frame, { wideScale: scene.wideScale ?? 1, realign: middle })
      : fitted);
}

/** Whether a stretch (finished seconds) lies inside one speaker close-up, give or take a frame or two. */
function insideCloseUp(startSec: number, endSec: number, shots: readonly SceneShot[]) {
  return soloShots(shots).some((shot) => startSec >= shot.start - 0.05 && endSec <= shot.end + 0.05);
}

/** The zoom a tight phrase shot gets over the wide picture: small enough to keep side facecams and clear the captions. */
export const WIDE_PICTURE_ZOOM = 1.05;

/**
 * Zooms that stay: with a wide picture between blurred bands, a full zoom shows only inside a speaker close-up. A big
 * zoom scales the whole framed picture, so over the wide shot it would push the picture under the captions in the
 * band below and cut off side facecams. There a tight shot gets a gentle zoom about the frame's middle instead, so
 * the phrase cuts still change the picture; punch-ins over the wide picture are dropped.
 */
export function zoomsForScene<Z extends { startSec: number; endSec: number; zoom: number; focusY?: number }, P extends { startSec: number; endSec: number }>(
  zooms: { zoomShots: readonly Z[]; punchIns: readonly P[] }, scene: Pick<CaptionScene, 'letterboxed' | 'speakerShots'>,
): { zoomShots: Z[]; punchIns: P[] } {
  if (!scene.letterboxed) return { zoomShots: [...zooms.zoomShots], punchIns: [...zooms.punchIns] };
  return {
    zoomShots: zooms.zoomShots.map((shot) => insideCloseUp(shot.startSec, shot.endSec, scene.speakerShots) || shot.zoom <= 1.001
      ? shot : { ...shot, zoom: Math.min(shot.zoom, WIDE_PICTURE_ZOOM), focusY: 0.5 }),
    punchIns: zooms.punchIns.filter((punch) => insideCloseUp(punch.startSec, punch.endSec, scene.speakerShots)),
  };
}

/**
 * Stickers that stay on screen: with a wide picture between blurred bands, a sticker shows only during a speaker
 * close-up (finished seconds); in the wide shot the captions take the band below the picture and a sticker would
 * land on the people in it.
 */
export function stickersForScene<S extends { atSec: number; durationSec: number }>(stickers: readonly S[],
  scene: Pick<CaptionScene, 'letterboxed' | 'speakerShots'>): S[] {
  if (!scene.letterboxed) return [...stickers];
  return stickers.filter((sticker) => {
    const middle = sticker.atSec + sticker.durationSec / 2;
    return soloShots(scene.speakerShots).some((shot) => middle >= shot.start && middle < shot.end);
  });
}

/** The captions file a render burns in for these cues (clip seconds), placed for the scene. */
export function clipCaptionAss(cues: readonly TimedSpeechCue[], scene: CaptionScene) {
  return placeClipCaptions(captionAss(cues, scene.look, scene.captionStyle, scene.keywords, scene.stickers, scene.frame), scene);
}

/** The framing script's answer; older builds printed only the shot list. */
type FramingShot = { start: number; end: number; center: number; path?: [number, number][]; with?: number; cut?: boolean };

/** Keeps only well-formed follow points inside the shot (times in order, centres 0-1). */
function cleanShot(raw: FramingShot): FramingShot {
  const { path, with: second, cut, ...rest } = raw;
  const shot: FramingShot = { ...rest, ...(typeof second === 'number' && second >= 0 && second <= 1 ? { with: second } : {}), ...(cut === true ? { cut } : {}) };
  if (!Array.isArray(path)) return shot;
  const points = path.filter((point): point is [number, number] => Array.isArray(point) && point.length === 2 &&
    point.every((v) => typeof v === 'number' && Number.isFinite(v)) && point[1] >= 0 && point[1] <= 1 &&
    point[0] >= shot.start - 0.01 && point[0] <= shot.end + 0.01);
  const ordered = points.every((point, index) => index === 0 || point[0] > points[index - 1]![0]);
  return ordered && points.length >= 2 ? { ...shot, path: points } : shot;
}

/** Cache version of speaker framing results: v5 also says whether the picture is people or a streamer's webcam over
 * something else, so older results are worked out again once. */
export const FRAMING_CACHE_VERSION = 'v5';

/** Whether a look follows one speaker at a time (`--solo`), which has its own cached framing (`solo-`). */
export function soloFraming(look: EditingStyleSpec | null | undefined) {
  return !!look?.motion.sourceStory && look.templates?.studio === 'RED';
}

export interface WebcamBox { x: number; y: number; width: number; height: number }

export interface SpeakerFraming {
  shots: FramingShot[]; faces: number[]; extent?: readonly [number, number] | null;
  /** The streamer's camera laid over a game or a screen, in pixels of the picture fitted to 1920x1080. */
  webcam?: WebcamBox;
  /** Whether people are what the picture shows; absent from results made before it was measured. */
  people?: boolean;
}

/**
 * What the picture shows decides the framing, not the kind the sound suggested: a streamer talking over a game sounds
 * like a conversation, and a loud vlog like a game. A webcam laid over something else is split off (`webcam`, when the
 * clip's layout has a place for it and it is not a wide retry) and the rest is framed as gameplay; a "gameplay" clip
 * that shows people is framed like talk. Shared with the editor preview.
 */
export function framedByPicture<T extends string>(
  clip: { contentType: T; layout: string; framingMode?: string | null | undefined },
  framing: Pick<SpeakerFraming, 'webcam' | 'people'> | null,
): { contentType: T | 'GAMEPLAY' | 'CONVERSATION'; webcam: WebcamBox | undefined } {
  const splits = clip.layout === 'SPLIT_FACECAM_BOTTOM' || clip.layout === 'PIP_FACECAM';
  if (framing?.webcam && splits) {
    return { contentType: 'GAMEPLAY', webcam: clip.framingMode === 'WIDE' ? undefined : framing.webcam };
  }
  return { contentType: clip.contentType === 'GAMEPLAY' && framing?.people ? 'CONVERSATION' : clip.contentType, webcam: undefined };
}

export function parseSpeakerFraming(stdout: string): SpeakerFraming {
  const parsed = JSON.parse(stdout) as unknown;
  if (Array.isArray(parsed)) return { shots: (parsed as FramingShot[]).map(cleanShot), faces: [] };
  const value = parsed as { shots?: unknown; faces?: unknown; extent?: unknown; webcam?: unknown; people?: unknown };
  const unit = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;
  const faces = Array.isArray(value.faces) && value.faces.length === 2 && value.faces.every(unit) ? value.faces as number[] : [];
  // Absent from framing printed before the script reported it; null when no face was seen.
  const [left, right] = Array.isArray(value.extent) && value.extent.length === 2 ? value.extent as unknown[] : [];
  const extent: readonly [number, number] | null | undefined = unit(left) && unit(right) && left < right
    ? [left, right] : value.extent === null ? null : undefined;
  const webcam = CreateCreatorRequestSchema.shape.facecamCrop.safeParse(value.webcam ?? undefined);
  return {
    shots: Array.isArray(value.shots) ? (value.shots as FramingShot[]).map(cleanShot) : [], faces, ...(extent !== undefined ? { extent } : {}),
    ...(webcam.success && webcam.data ? { webcam: webcam.data } : {}),
    ...(typeof value.people === 'boolean' ? { people: value.people } : {}),
  };
}

async function writeTurns(directory: string, turnsJson: string) {
  const path = join(directory, 'speaker-turns.json');
  await writeFile(path, turnsJson);
  return path;
}

/**
 * Download only [fromSec, toSec] of a platform recording, re-timed so it starts at zero, as
 * `source.mp4`. This is the only video a caption-first clip ever downloads.
 */
/** The format choice for sections: direct HTTPS formats first (see downloadSection). */
const SECTION_FORMAT = 'bv*[height<=1080][ext=mp4][vcodec^=avc1][protocol^=http]+ba[ext=m4a][protocol^=http]/' +
  'bv*[height<=1080][protocol^=http]+ba[protocol^=http]/' +
  'bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b';

/**
 * A YouTube section from only the fragments it needs, in parallel ranges (fast-section.ts): about 6 s where
 * yt-dlp took 37 s. Returns where source.mp4 starts, or null when the formats are not indexed MP4 on YouTube's CDN; yt-dlp is used then.
 */
async function downloadSectionRanges(url: string, fromSec: number, toSec: number, directory: string) {
  const { stdout } = await promisify(execFile)(process.env['YOUTUBE_SOURCE_PYTHON'] || 'python3', [
    '-m', 'yt_dlp', '--ignore-config', '--no-playlist', '--socket-timeout', '15', '--no-warnings', '--js-runtimes', 'node',
    ...youTubeAccessArgs(), '-f', SECTION_FORMAT, '-g', url,
  ], { timeout: 60_000, maxBuffer: 1024 * 1024 });
  const [videoUrl, audioUrl, extra] = stdout.trim().split(/\r?\n/);
  if (!videoUrl || !audioUrl || extra || !isYouTubeMediaUrl(videoUrl) || !isYouTubeMediaUrl(audioUrl)) return null;
  const video = { path: join(directory, 'section.video.mp4'), startSec: 0 };
  const audio = { path: join(directory, 'section.audio.m4a'), startSec: 0 };
  [video.startSec, audio.startSec] = await Promise.all([
    downloadMp4Section(videoUrl, fromSec, toSec, video.path),
    downloadMp4Section(audioUrl, fromSec, toSec, audio.path),
  ]);
  await promisify(execFile)('ffmpeg', sectionMuxArgs(video, audio, fromSec, toSec, 'source.mp4'),
    { cwd: directory, timeout: cpuStepMs(120_000), maxBuffer: 256 * 1024 });
  await Promise.all([rm(video.path, { force: true }), rm(audio.path, { force: true })]);
  return fromSec;
}

/**
 * A Twitch or Kick section from only the HLS segments it needs, fetched in parallel (fast-section.ts): 4.0 s
 * where yt-dlp took 9.4 s. Returns where source.mp4 starts (the segment holding `fromSec`), or null when the
 * recording is not one plain HLS stream on their CDN.
 */
async function downloadSectionSegments(url: string, fromSec: number, toSec: number, directory: string) {
  const { stdout } = await promisify(execFile)(process.env['YOUTUBE_SOURCE_PYTHON'] || 'python3', [
    '-m', 'yt_dlp', '--ignore-config', '--no-playlist', '--socket-timeout', '15', '--no-warnings',
    '-f', SECTION_FORMAT, '-g', url,
  ], { timeout: 60_000, maxBuffer: 1024 * 1024 });
  const [playlistUrl, extra] = stdout.trim().split(/\r?\n/);
  if (!playlistUrl || extra || !isHlsMediaUrl(playlistUrl) || !new URL(playlistUrl).pathname.endsWith('.m3u8')) return null;
  const joined = { path: join(directory, 'section.segments.ts'), startSec: 0 };
  try {
    joined.startSec = await downloadHlsSection(playlistUrl, fromSec, toSec, joined.path);
    await cutHlsSection(joined, toSec, directory, cpuStepMs(120_000));
  } finally {
    await rm(joined.path, { force: true });
  }
  return joined.startSec;
}

async function downloadSection(url: string, fromSec: number, toSec: number, directory: string, live = false): Promise<number> {
  const youtube = /(^|\.)youtube\.com$|^youtu\.be$/.test(new URL(url).hostname);
  let liveEnded = false;
  if (live && youtube) {
    // A clip made while the broadcast is live: its section comes from the live HLS playlist by segment number
    // (live-fetch.ts), through the proxy. Once the broadcast has ended the replay is fetched as usual below.
    try {
      const { startSec } = await fetchLiveSection(url, fromSec, toSec, directory);
      if ((await stat(join(directory, 'source.mp4'))).size > MAX_SOURCE_BYTES) throw new Error('Recording section is too large');
      return startSec;
    } catch (error) {
      if (!(error instanceof NotLiveError)) throw error;
      await rm(join(directory, 'source.mp4'), { force: true });
      liveEnded = true;
    }
  }
  try {
    return await downloadPublishedSection(url, fromSec, toSec, directory, youtube);
  } catch (error) {
    if (error instanceof Error && error.message === 'Recording section is too large') throw error;
    // The broadcast ended moments ago and YouTube is still making the replay: wait for it instead of failing.
    if (liveEnded) throw new ReplayPendingError('The broadcast ended and its replay is not ready yet', { cause: error });
    throw error;
  }
}

/** Pause before retrying a section download YouTube refused; RENDER_BLOCKED_RETRY_MS shortens it in tests. */
function sectionBlockedRetryMs() {
  const value = Number(process.env['RENDER_BLOCKED_RETRY_MS']);
  return Number.isFinite(value) && value >= 0 ? value : YOUTUBE_RETRY_AFTER_BLOCK_MS;
}

/**
 * How long yt-dlp may take for one section. Five minutes was too short on a server short of CPU: a clip failed exactly
 * at that limit, after its connection had broken.
 */
export const SECTION_DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

/**
 * How ffmpeg reads the remote section: reconnect instead of failing on a dropped connection. From YouTube, one that
 * sends nothing for 30 s (rw_timeout, in microseconds) counts as dropped too: a frozen connection otherwise waits until
 * the time limit above, and with it ffmpeg asks again from the byte it reached. A slow one that still sends is not cut.
 * Not for Twitch and Kick: they are HLS, where ffmpeg skips the rest of a timed-out segment and reports success, so the
 * clip would silently miss a piece.
 */
export function sectionInputArgs(youtube: boolean) {
  return `-reconnect 1 -reconnect_streamed 1 -reconnect_delay_max 5${youtube ? ' -rw_timeout 30000000' : ''}`;
}

/** `section.mp4` to `source.mp4`: one normalization pass, as for analysis chunks, so both clocks start at zero. */
async function normaliseSection(directory: string) {
  await promisify(execFile)('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', 'section.mp4', '-map', '0:v:0', '-map', '0:a:0',
    '-c:v', 'copy', '-af', 'aresample=async=1:first_pts=0', '-c:a', 'aac', 'source.mp4'],
  { cwd: directory, timeout: cpuStepMs(120_000), maxBuffer: 256 * 1024 });
}

/** A section of a published recording (not a live broadcast). Returns where source.mp4 starts. */
export async function downloadPublishedSection(url: string, fromSec: number, toSec: number, directory: string, youtube: boolean): Promise<number> {
  try {
    // Through a proxy, YouTube's media URLs only work from the proxy's address: yt-dlp downloads the section instead.
    const startSec = youtube && youTubeProxied() ? null
      : await (youtube ? downloadSectionRanges : downloadSectionSegments)(url, fromSec, toSec, directory);
    if (startSec !== null) {
      if ((await stat(join(directory, 'source.mp4'))).size > MAX_SOURCE_BYTES) throw new Error('Recording section is too large');
      return startSec;
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'Recording section is too large') throw error;
    console.warn('Fast section download failed; using yt-dlp', error instanceof Error ? error.message.slice(0, 200) : 'unknown');
    await rm(join(directory, 'source.mp4'), { force: true });
  }
  const ytDlp = (access: string[], searchArgs: readonly string[] = []) => promisify(execFile)(process.env['YOUTUBE_SOURCE_PYTHON'] || 'python3', [
    '-m', 'yt_dlp', '--ignore-config', '--no-playlist', '--socket-timeout', '15', '--retries', '2', '--no-warnings',
    '--no-progress', ...access,
    '--downloader-args', `ffmpeg_i:${[...searchArgs, sectionInputArgs(youtube)].join(' ')}`,
    // No --force-keyframes-at-cuts: it re-encodes the whole section (29 s of 34 s on Twitch, 95 s on YouTube).
    // A stream copy starts on the same timeline within one frame, and the render re-encodes anyway.
    '--download-sections', `*${fromSec.toFixed(2)}-${toSec.toFixed(2)}`,
    // Direct HTTPS formats first: cutting a section deep into YouTube's HLS-only formats (such as 616) makes
    // ffmpeg walk the playlist and time out (42 min into a 5.5 h replay: over 4 min, against 33 s over HTTPS).
    // Twitch and Kick only offer HLS, so those fall through to the original choices.
    '-f', SECTION_FORMAT,
    '--merge-output-format', 'mp4', '-o', 'section.%(ext)s', url,
  ], { cwd: directory, timeout: SECTION_DOWNLOAD_TIMEOUT_MS, maxBuffer: 1024 * 1024 });
  const access = youtube ? ['--js-runtimes', 'node', ...youTubeAccessArgs()] : [];
  try {
    await ytDlp(access);
  } catch (error) {
    // YouTube refused this address (a 403 or a bot check): ask WARP for a new one and try once more now. Or the
    // proxy itself dropped the connection (WARP not connected behind its relay): ask it to reconnect, then the same.
    const said = error instanceof Error ? error.message : '';
    const blocked = youtube && isYouTubeBlocked(said);
    const dropped = youtube && !blocked && access.includes('--proxy') && isProxyConnectionFailure(said);
    if (!blocked && !dropped) throw error;
    if (blocked) noteYouTubeBlocked(access);
    else noteProxyConnectionFailure(access);
    console.warn(blocked ? 'YouTube refused the section download; retrying through a new proxy address'
      : 'The proxy dropped the section download; retrying once it reconnects');
    await new Promise(resolve => setTimeout(resolve, sectionBlockedRetryMs()));
    for (const name of await readdir(directory)) if (name.startsWith('section.')) await rm(join(directory, name), { force: true });
    await ytDlp(['--js-runtimes', 'node', ...youTubeAccessArgs()]);
  }
  try {
    await normaliseSection(directory);
  } catch (error) {
    if (!/matches no streams/.test(String((error as { stderr?: unknown }).stderr ?? ''))) throw error;
    // Sound that starts some seconds in is left out by ffmpeg's short search for streams: search all of it once.
    await clearSection(directory);
    await ytDlp(youtube ? ['--js-runtimes', 'node', ...youTubeAccessArgs()] : [], LONG_STREAM_SEARCH);
    const ends = await streamEnds(join(directory, 'section.mp4'));
    if (ends.pictureSec !== null && ends.soundSec === null) throw new SectionSoundError('none', 'The section has no sound track');
    await normaliseSection(directory);
  }
  if ((await stat(join(directory, 'source.mp4'))).size > MAX_SOURCE_BYTES) throw new Error('Recording section is too large');
  return fromSec;
}

/**
 * Sections of public recordings, shared by every clip, version and retry cut from the same part of a
 * recording: `shared/sections/<recording hash>/<from ms>-<to ms>.mp4`. Made from public videos like the
 * shared analyses, so not part of any workspace's folder.
 */
const SECTION_CACHE_PREFIX = 'shared/sections';

/** Where the kept parts of a cut (pauses removed, for a transition this long) are cached; null without a section. */
export function pauseCacheKey(clip: Pick<ClipJob, 'sourceSectionUrl' | 'startSec' | 'endSec'>, transitionSec: number) {
  return clip.sourceSectionUrl ? `${sectionCacheFolder(clip.sourceSectionUrl)}pauses/v1-${Math.round(clip.startSec * 1000)}-${
    Math.round(clip.endSec * 1000)}-t${Math.round(transitionSec * 1000)}.json` : null;
}

export function sectionCacheFolder(url: string) {
  return `${SECTION_CACHE_PREFIX}/${createHash('sha256').update(url).digest('hex').slice(0, 32)}/`;
}

/** The whisper model that times an automatic clip's final captions. */
export function finalCaptionModel() {
  return process.env['CLIP_FINAL_CAPTION_MODEL']?.trim() || process.env['YOUTUBE_WHISPER_MODEL']?.trim() || null;
}

/**
 * The language a clip's captions are transcribed in: the creator's when they set one, else the one analysis fixed for
 * the whole recording (its caption track, YouTube's stated language, or whisper's detection on its busiest stretch).
 * Never guessed again per clip: on 20-60 s of mixed or noisy speech whisper's guess wanders (Hindi heard as Urdu,
 * English chess commentary as Bengali), and a wrong forced language makes whisper translate instead of transcribe.
 */
export function clipLanguage(spokenLanguage: string | null | undefined, analysisCost: string | { detectedLanguage?: unknown } | null | undefined) {
  if (spokenLanguage && spokenLanguage !== 'auto') return spokenLanguage;
  let detected: unknown;
  try { detected = typeof analysisCost === 'string' ? (JSON.parse(analysisCost) as { detectedLanguage?: unknown }).detectedLanguage : analysisCost?.detectedLanguage; } catch { detected = undefined; }
  return typeof detected === 'string' && /^[a-z]{2,3}$/.test(detected) ? detected : 'auto';
}

/** Languages written in Latin letters: a caption line in another script was not heard in them. */
const LATIN_LANGUAGES = new Set(['en', 'es', 'pt', 'fr', 'de', 'it', 'nl', 'pl', 'tr', 'id', 'ms', 'tl', 'vi', 'sv', 'da', 'no', 'fi', 'ro', 'cs', 'hu']);

/**
 * Whether saved caption words hold a line in the wrong script, such as Chinese in an English clip. Clips made before
 * a recording's language was settled can have one; those words are heard again instead of reused. A language mix is
 * left alone. Without a known language, the script most letters are in decides.
 */
export function heardInWrongScript(cues: readonly { text: string }[], language: string) {
  const count = (text: string) => {
    const letters = text.match(/\p{L}/gu)?.length ?? 0;
    return { letters, latin: text.match(/\p{Script=Latin}/gu)?.length ?? 0 };
  };
  const all = count(cues.map((cue) => cue.text).join(' '));
  if (language === 'auto' ? all.latin * 2 <= all.letters : !LATIN_LANGUAGES.has(language)) return false;
  return cues.some((cue) => { const { letters, latin } = count(cue.text); return letters >= 2 && latin * 2 < letters; });
}

/** Where a clip's timed caption words are cached: the same cut, model and language always gives the same words. */
export function clipCaptionCacheKey(sectionUrl: string, startSec: number, endSec: number, model: string, language: string | null | undefined) {
  return `${sectionCacheFolder(sectionUrl)}captions/v1-${Math.round(startSec * 1000)}-${Math.round(endSec * 1000)}-${basename(model)}-${!language || language === 'auto' ? 'auto-v2' : language}.json`;
}

/**
 * The speech inside a clip, from precise recording-time cues with word times, moved to count from the clip's start
 * and cut at its edges (a word survives when its middle is inside). Pure, for tests.
 */
export function clipSpeechCues(speech: readonly TimedSpeechCue[], startSec: number, endSec: number): TimedSpeechCue[] {
  const inside = (from: number, to: number) => (from + to) / 2 >= startSec && (from + to) / 2 <= endSec;
  const ms = (sec: number) => Math.round(sec * 1000) / 1000;
  return speech.flatMap((cue) => {
    const words = cue.words?.filter((word) => inside(word.startSec, word.endSec))
      .map((word) => ({ ...word, startSec: ms(Math.max(0, word.startSec - startSec)), endSec: ms(Math.min(endSec, word.endSec) - startSec) }));
    if (cue.words && !words?.length) return [];
    if (!cue.words && !inside(cue.startSec, cue.endSec)) return [];
    const from = words?.length ? words[0]!.startSec : ms(Math.max(0, cue.startSec - startSec));
    const to = words?.length ? words.at(-1)!.endSec : ms(Math.min(endSec, cue.endSec) - startSec);
    return [{ ...cue, startSec: from, endSec: to, text: words?.length && words.length < cue.words!.length ? words.map((word) => word.text.trim()).join(' ').replace(/\s+([,.!?;:])/g, '$1') : cue.text,
      ...(words ? { words } : {}) }];
  });
}

/**
 * The platform's caption words for a clip, timed by what the recognizer heard in it (caption-alignment.ts): the small
 * local model mishears names and speech over noise ("WrestleMania" as "rest of meaning"). Null when the recording has
 * no platform captions there or the two are not the same speech; the clip then keeps the recognizer's words. Pure.
 */
export function clipWordsFromCaptions(captions: readonly TimedSpeechCue[], heard: readonly TimedSpeechCue[], startSec: number, endSec: number): TimedSpeechCue[] | null {
  const onRecording = heard.map((cue) => ({ ...cue, startSec: cue.startSec + startSec, endSec: cue.endSec + startSec,
    ...(cue.words ? { words: cue.words.map((word) => ({ ...word, startSec: word.startSec + startSec, endSec: word.endSec + startSec })) } : {}) }));
  const timed = timeCaptionWords(captions, onRecording, startSec, endSec);
  const cues = timed && clipSpeechCues(timed, startSec, endSec);
  return cues?.length ? cues : null;
}

/**
 * The clip's words from the recording's analysis, counted from the clip's start: a refined moment that covers the cut
 * and was heard by the model the render would use. Null when there is none or nobody speaks in it; the render then
 * hears the clip itself. Words of the quick scan never count: against this model they differed in 10-41 % of the
 * words on four real clips. Pure.
 */
export function savedClipWords(moments: readonly SpokenMoment[], startSec: number, endSec: number, model: string): TimedSpeechCue[] | null {
  const holds = (from: number, to: number) => from <= startSec + 0.05 && to >= endSec - 0.05;
  for (const moment of moments) {
    if (!moment.speech?.length || moment.speechModel !== basename(model)) continue;
    const { speechSpan } = moment;
    if (!holds(moment.startSec, moment.endSec) && !(speechSpan && holds(speechSpan.startSec, speechSpan.endSec))) continue;
    const cues = clipSpeechCues(moment.speech, startSec, endSec);
    if (cues.length) return cues;
  }
  return null;
}

interface SpokenMoment {
  startSec: number; endSec: number; speech?: TimedSpeechCue[]; speechModel?: string; speechSpan?: { startSec: number; endSec: number };
}

/** Stores a clip's caption words where the render looks first, so it does not transcribe the clip again. */
export async function seedClipCaptions(storage: S3StorageConfig, key: string, cues: readonly TimedSpeechCue[]) {
  try {
    const response = await fetch(createPresignedS3Url({ config: storage, method: 'PUT', objectKey: key }), {
      method: 'PUT', body: JSON.stringify(cues), headers: { 'Content-Type': 'application/json' }, redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    return response.ok;
  } catch {
    return false; // the render transcribes the clip itself
  }
}

export function sectionCacheKey(url: string, fromSec: number, toSec: number) {
  return `${sectionCacheFolder(url)}${Math.round(fromSec * 1000)}-${Math.round(toSec * 1000)}.mp4`;
}

/** The shortest cached section that holds all of [fromSec, toSec], with the time it starts at. */
export function pickCachedSection(keys: readonly string[], fromSec: number, toSec: number) {
  let best: { key: string; fromSec: number; toSec: number } | null = null;
  for (const key of keys) {
    const match = /\/(\d+)-(\d+)\.mp4$/.exec(key);
    if (!match) continue;
    const from = Number(match[1]) / 1000;
    const to = Number(match[2]) / 1000;
    // Starting at most a minute early keeps the extra download small.
    if (from <= fromSec + 0.001 && to >= toSec - 0.001 && fromSec - from <= 60 && (!best || to - from < best.toSec - best.fromSec)) {
      best = { key, fromSec: from, toSec: to };
    }
  }
  return best;
}

/** How much picture a section may miss at its end: the finished clip's length may be this far off too. */
const SECTION_SHORT_SEC = 0.25;

/** Where the picture and the sound of a file end, in its own seconds; null for one it does not have. */
async function streamEnds(path: string) {
  const { stdout } = await promisify(execFile)('ffprobe', ['-v', 'error', '-show_entries',
    'stream=codec_type,start_time,duration', '-of', 'json', path], { timeout: cpuStepMs(15_000), maxBuffer: 16_384 });
  const { streams = [] } = JSON.parse(stdout) as { streams?: { codec_type?: string; start_time?: string; duration?: string }[] };
  const endOf = (type: string) => {
    const stream = streams.find((entry) => entry.codec_type === type);
    return stream ? (Number(stream.start_time) || 0) + Number(stream.duration) : null;
  };
  return { pictureSec: endOf('video'), soundSec: endOf('audio') };
}

/**
 * Seconds of picture and of sound missing before `needSec` (seconds in the file); 0 when it is all there or cannot be
 * read. Without a sound track, all of it is missing.
 */
export async function missingFromSection(path: string, needSec: number) {
  const short = (endSec: number | null) => endSec !== null && Number.isFinite(endSec) && needSec - endSec > SECTION_SHORT_SEC ? needSec - endSec : 0;
  try {
    const { pictureSec, soundSec } = await streamEnds(path);
    return { pictureSec: short(pictureSec), soundSec: soundSec === null && pictureSec !== null ? needSec : short(soundSec) };
  } catch (error) {
    warnOnce('Section length check', error);
    return { pictureSec: 0, soundSec: 0 };
  }
}

/** Sound may end this much before the clip (a recording's last moments) and is then held as silence. */
const SILENT_END_SEC = 2;

/** Extends the sound of `source.mp4` with silence up to `untilSec`, so it covers the picture. */
export async function holdSound(directory: string, untilSec: number) {
  await promisify(execFile)('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', 'source.mp4', '-map', '0:v:0', '-map', '0:a:0',
    '-c:v', 'copy', '-af', `apad=whole_dur=${untilSec.toFixed(3)}`, '-c:a', 'aac', 'section.held.mp4'],
  { cwd: directory, timeout: cpuStepMs(120_000), maxBuffer: 256 * 1024 });
  await rename(join(directory, 'section.held.mp4'), join(directory, 'source.mp4'));
}

/**
 * `source.mp4` for [fromSec, toSec] of a platform recording: from the section cache when an earlier clip,
 * version or retry already fetched it, otherwise downloaded and then cached. Returns where the file starts
 * in the recording, whether the cache was used, and how much picture is missing before `needSec`. A cache failure
 * never fails the render.
 *
 * A download can end early without an error (a lost connection, a replay still being written), in the picture or only in
 * the sound. Such a file is downloaded once more and never cached, because every later try of the clip would get the
 * same short file. Throws SectionSoundError when the sound is still short: half a clip in silence is no clip.
 */
async function fetchSection(storage: S3StorageConfig, url: string, fromSec: number, toSec: number, directory: string,
  { live = false, needSec = toSec }: { live?: boolean; needSec?: number } = {}) {
  const source = join(directory, 'source.mp4');
  try {
    const cached = pickCachedSection(await listObjectKeys(storage, sectionCacheFolder(url)), fromSec, toSec);
    if (cached) {
      await downloadSource(storage, cached.key, source, MAX_SOURCE_BYTES);
      const missing = await missingFromSection(source, needSec - cached.fromSec);
      if (!missing.pictureSec && !missing.soundSec) return { startSec: cached.fromSec, cached: true, missingSec: 0 };
      console.warn(`Cached section ends early (${shortText(missing)}); downloading it again`);
    }
  } catch (error) {
    warnOnce('Section cache read', error);
  }
  await clearSection(directory);
  // An HLS section (live, Twitch, Kick) starts on a segment boundary, at most one segment before fromSec.
  let startSec = await downloadSection(url, fromSec, toSec, directory, live);
  let missing = await missingFromSection(source, needSec - startSec);
  if (missing.pictureSec || missing.soundSec) {
    console.warn(`Downloaded section ends early (${shortText(missing)}); downloading it once more`);
    await clearSection(directory);
    startSec = await downloadSection(url, fromSec, toSec, directory, live);
    missing = await missingFromSection(source, needSec - startSec);
    if (missing.pictureSec) return { startSec, cached: false, missingSec: missing.pictureSec };
    if (missing.soundSec > SILENT_END_SEC) {
      throw new SectionSoundError(missing.soundSec >= needSec - startSec ? 'none' : 'short',
        `The sound of the downloaded section ends ${missing.soundSec.toFixed(1)} s before the clip does`);
    }
    if (missing.soundSec) await holdSound(directory, needSec - startSec);
  }
  try {
    await putFile(storage, sectionCacheKey(url, startSec, toSec), source, 'video/mp4');
  } catch (error) {
    warnOnce('Section cache write', error);
  }
  return { startSec, cached: false, missingSec: 0 };
}

const shortText = (missing: { pictureSec: number; soundSec: number }) =>
  `picture ${missing.pictureSec.toFixed(1)} s, sound ${missing.soundSec.toFixed(1)} s`;

/** Removes what an earlier section download left: yt-dlp and ffmpeg both refuse to write over it. */
async function clearSection(directory: string) {
  for (const name of await readdir(directory)) {
    if (name === 'source.mp4' || name.startsWith('section.')) await rm(join(directory, name), { force: true });
  }
}

/**
 * A result stored as JSON under `key`: read when it is there, otherwise computed and stored. Without a key
 * it is always computed. Cache trouble never fails the work, it only means doing it again.
 */
async function cachedResult<T>(storage: S3StorageConfig, key: string | null, compute: () => Promise<T>) {
  if (key) {
    try {
      const response = await fetch(createPresignedS3Url({ config: storage, method: 'GET', objectKey: key }), {
        redirect: 'error', signal: AbortSignal.timeout(15_000),
      });
      if (response.ok) return { value: await response.json() as T, cached: true };
    } catch (error) {
      warnOnce('Render cache read', error);
    }
  }
  const value = await compute();
  if (key) {
    try {
      const response = await fetch(createPresignedS3Url({ config: storage, method: 'PUT', objectKey: key }), {
        method: 'PUT', body: JSON.stringify(value), headers: { 'Content-Type': 'application/json' }, redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`Storage upload failed with HTTP ${response.status}`);
    } catch (error) {
      warnOnce('Render cache write', error);
    }
  }
  return { value, cached: false };
}

/** Streamed from disk with an explicit length (S3 presigned PUTs need one), so a file never sits in memory. */
export async function putFile(storage: S3StorageConfig, objectKey: string, path: string, contentType: string) {
  const bytes = (await stat(path)).size;
  const response = await fetch(createPresignedS3Url({ config: storage, method: 'PUT', objectKey }), {
    method: 'PUT', body: Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>, duplex: 'half', redirect: 'error',
    headers: { 'Content-Type': contentType, 'Content-Length': String(bytes) }, signal: AbortSignal.timeout(5 * 60_000),
  } as RequestInit & { duplex: 'half' });
  if (!response.ok) throw new Error(`Storage upload failed with HTTP ${response.status}`);
}

/**
 * Uploads bytes already in memory. fetch sets Content-Length from the body itself; setting it by hand as well made
 * every such upload fail with "invalid content-length header" once the npm undici package (yt-dlp-access.ts) became
 * the global fetch dispatcher, so thumbnails were silently missing. Streamed bodies (putFile) still need the header.
 */
export async function putBytes(storage: S3StorageConfig, objectKey: string, bytes: Uint8Array, contentType: string) {
  const response = await fetch(createPresignedS3Url({ config: storage, method: 'PUT', objectKey }), {
    method: 'PUT', body: bytes, redirect: 'error', signal: AbortSignal.timeout(60_000), headers: { 'Content-Type': contentType },
  });
  return response.ok;
}

/** Keys for the consecutive analysis chunks a clip spans. Non-chunked sources always use one key. */
export function sourceChunkKeys(firstKey: string, count: number) {
  const match = /^(.*\/chunks\/)(\d+)\.mp4$/.exec(firstKey);
  if (!match || count <= 1) return [firstKey];
  if (count > 2) throw new Error('A clip may span at most two recording chunks');
  return Array.from({ length: count }, (_, index) => `${match[1]}${Number(match[2]) + index}.mp4`);
}

export async function downloadSource(storage: S3StorageConfig, key: string, target: string, budget: number) {
  const response = await fetch(createPresignedS3Url({ config: storage, method: 'GET', objectKey: key }), {
    redirect: 'error', signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok || !response.body) throw new Error('Source video upload is missing');
  if (Number(response.headers.get('content-length')) > budget) {
    await response.body.cancel();
    throw new Error('Source video is too large');
  }
  const body = response.body;
  let bytes = 0;
  await pipeline(async function* () {
    for await (const chunk of body) {
      bytes += chunk.byteLength;
      if (bytes > budget) throw new Error('Source video is too large');
      yield chunk;
    }
  }, createWriteStream(target));
  return bytes;
}

/**
 * Captions come from the final audio, so their clock matches playback. What remains to check is whether
 * the cut itself clipped a phrase at either end.
 */
export function reviewCaptionTiming(cues: readonly { startSec: number; endSec: number; text: string }[], durationSec: number) {
  for (const [index, cue] of cues.entries()) {
    if (cue.startSec < 0 || cue.endSec > durationSec + 0.05 || cue.endSec <= cue.startSec ||
      (index > 0 && cue.startSec < cues[index - 1]!.endSec - 0.001)) return 'Caption timing does not match the rendered audio.';
  }
  const first = cues[0];
  const last = cues.at(-1);
  if (first && first.startSec < 0.02 && /^[a-z]/.test(first.text.trim())) return 'The opening phrase starts mid-sentence.';
  if (last && last.endSec >= durationSec - 0.02 && !/[.!?…।॥]["')\]]?$/.test(last.text.trim())) return 'The closing phrase is cut off.';
  return undefined;
}

/** Why a clip without a heard word waits for a person instead of posting by itself. */
export const NO_SPEECH_ISSUE = 'No words were heard, so this clip has no captions.';

export interface RenderOverrides {
  /** Captions typed by a person, timed from the start of the clip; they replace generated captions. */
  userCaptions?: TimedSpeechCue[];
  /**
   * Make one frame instead of the video: the picture at `atSec` (clip seconds on the uncut clip) as a JPEG
   * named `file` in the work folder. Nothing is stored; the result's objectKey is empty.
   */
  still?: { atSec: number; file: string };
  /** The clip's cached section already on this machine (where it starts in the recording), used instead of downloading it. */
  section?: { path: string; startSec: number };
  /** Parts a person cut out in the editor (clip seconds), removed on top of any pauses the style removes. */
  cuts?: readonly TimeRange[];
  /** Manual framing from the editor (clip seconds): replaces speaker framing. */
  reframe?: { points: readonly { t: number; centerX: number }[] } | null;
  /** Free text boxes from the editor (clip seconds), drawn with the template graphics. */
  texts?: readonly TextBox[];
  /** First render of an automated clip: make it in the shape the editing style asks for (9:16 when it names none). */
  styleShape?: boolean;
  /** Size of the finished picture (another shape than 9:16 is made in the editor); 1080x1920 when absent. */
  frame?: FrameSize;
}

/**
 * Manual framing as one close-up over the whole clip: the window's centre follows the points (straight lines
 * between them, held before the first and after the last), the same maths as speaker close-ups.
 */
export function manualShot(points: readonly { t: number; centerX: number }[], durationSec: number): FramingShot {
  const sorted = [...points].sort((a, b) => a.t - b.t);
  return {
    start: 0, end: durationSec, center: sorted[0]!.centerX,
    ...(sorted.length >= 2 ? { path: sorted.map((p) => [p.t, p.centerX] as [number, number]) } : {}),
  };
}

/** Text boxes on the finished timeline (hidden ones and those wholly inside a removed part left out). */
export function textsOnTimeline(texts: readonly TextBox[], parts: readonly TimeRange[] | null, blendSec: number,
  frame: FrameSize = VERTICAL_FRAME, offsetSec = 0): OverlayText[] {
  return texts.flatMap((box) => {
    if (box.hidden) return [];
    // After a cold open (offsetSec) the boxes keep their place in the clip; the repeat in front shows none.
    const startSec = parts ? mapTime(box.startSec, parts, blendSec, 'next') : box.startSec;
    const endSec = parts ? mapTime(box.endSec, parts, blendSec, 'previous') : box.endSec;
    if (startSec === null || endSec === null || endSec - startSec < 0.1) return [];
    if (offsetSec) return [{ text: box.text, startSec: startSec + offsetSec, endSec: endSec + offsetSec, x: Math.min(frame.width, box.x), y: Math.min(frame.height, box.y), preset: box.preset, sizePx: box.sizePx }];
    // A box placed on another shape stays inside this frame.
    const x = Math.min(frame.width, box.x);
    const y = Math.min(frame.height, box.y);
    return [{ text: box.text, startSec, endSec, x, y, preset: box.preset, sizePx: box.sizePx }];
  });
}

/**
 * Speaker shots (clip seconds) on the finished timeline: the cold open's own copy first (cut where the clip
 * proper starts), then every shot in its place. Without a cold open, `remapShots` over the kept parts.
 */
export function shotsOnTimeline<T extends { start: number; end: number; path?: ReadonlyArray<readonly [number, number]> }>(
  shots: readonly T[], timeline: Pick<EditTimeline, 'parts' | 'coldOpen' | 'blendSec' | 'bodyOffsetSec'>,
): T[] {
  const { parts, coldOpen, blendSec, bodyOffsetSec: by } = timeline;
  const shift = (shot: T, limit = Infinity): T | null => {
    const end = Math.min(limit, shot.end + by);
    if (end - (shot.start + by) < 0.3) return null;
    const path = shot.path?.map(([t, c]) => [t + by, c] as [number, number]).filter(([t]) => t <= end);
    return { ...shot, start: shot.start + by, end, ...(shot.path ? { path } : {}) };
  };
  const body = remapShots(shots, parts, blendSec).flatMap((shot) => (by ? shift(shot) ?? [] : [shot]));
  if (!coldOpen?.length) return body;
  const teaser = remapShots(shots, coldOpen, blendSec).flatMap((shot) => {
    const end = Math.min(shot.end, by + blendSec);
    if (end - shot.start < 0.3) return [];
    return [{ ...shot, end, ...(shot.path ? { path: shot.path.filter(([t]) => t <= end) } : {}) }];
  });
  return closeShotGaps([...teaser, ...body]);
}

/** The longest hole between two shots that is held over, so the wide picture never flashes up for a few frames. */
const SHOT_GAP_SEC = 0.5;

/** Holds each shot until the next when only a few frames lie between them (a shot too short to keep, a removed pause). */
export function closeShotGaps<T extends { start: number; end: number }>(shots: readonly T[]): T[] {
  return shots.map((shot, index) => {
    const next = shots[index + 1];
    return next && next.start > shot.end && next.start - shot.end <= SHOT_GAP_SEC ? { ...shot, end: next.start } : shot;
  });
}

/** The parts of the source the render plays, in order (the cold open's first), from where the clip starts in it. */
export function sourceSegments(timeline: Pick<EditTimeline, 'segments'>, clipInSec: number): TimeRange[] {
  return timeline.segments.map((part) => ({ startSec: clipInSec + part.startSec, endSec: clipInSec + part.endSec }));
}

/** The asked-for moment falls in a pause the export removes, so the finished clip has no such frame. */
export class FrameCutError extends Error {
  constructor() { super('That moment is cut from the export'); }
}

export interface RenderStage { message: string }

/**
 * Rough sentence timings for a transcript without word timings: each sentence gets a share of the clip in
 * proportion to its length. Only used to place zoom punch-ins on clips whose captions are not re-timed.
 */
export function spreadSentences(transcript: string, durationSec: number): TimedSpeechCue[] {
  const sentences = transcript.split(/(?<=[.!?।॥])\s+/).map((s) => s.trim()).filter(Boolean);
  const total = sentences.reduce((sum, sentence) => sum + sentence.length, 0);
  let at = 0;
  return sentences.map((text) => {
    const startSec = at;
    at += (durationSec * text.length) / Math.max(1, total);
    return { startSec, endSec: at, text };
  });
}

/**
 * Captions for timed speech: the editing style's look, or the plain preset. Word highlighting is always on
 * (the automatic final-caption path used to turn it off by mistake).
 */
export function captionAss(cues: readonly TimedSpeechCue[], look: EditingStyleSpec | null, captionStyle: CaptionStyleId,
  keywords: readonly string[] = [], stickers = false, frame: FrameSize = VERTICAL_FRAME) {
  return look ? buildStyledAss(cues, look.captions, { keywords, stickers }, frame) : buildWordSyncedAss(cues, captionStyle, true, frame);
}

/** Effects bundled in the worker image (Kenney, CC0) used for these kinds when the workspace has none of its own. */
const BUNDLED_SFX = ['POP', 'BOOM', 'CHIME', 'WHOOSH', 'CASH', 'SWIPE'] as const;

/**
 * Bundled recorded effects for the kinds the workspace's media library does not cover, copied into the
 * render folder (the filter graph only reads plain names there). Without `CLIP_SFX_DIR` the built-in
 * synthesized effects are used, as before.
 */
async function bundledSfxSamples(directory: string, own: Partial<Record<SfxPresetId, string>>) {
  const dir = process.env['CLIP_SFX_DIR']?.trim();
  const found: Partial<Record<SfxPresetId, string>> = {};
  if (!dir) return found;
  for (const preset of BUNDLED_SFX) {
    if (own[preset]) continue;
    const name = `bundled-${preset.toLowerCase()}.ogg`;
    try {
      await copyFile(join(dir, `${preset}.ogg`), join(directory, name));
      found[preset] = name;
    } catch { /* not bundled: the synthesized effect plays */ }
  }
  return found;
}

/** Where stickers sit: just above bottom captions, below top ones, above middle ones; centred, 170 px. */
const STICKER_PX = 170;
/** Sticker tops (9:16 frame): below top and middle captions, above bottom ones (which end 480 px up), clear of faces. */
function stickerTop(position: 'TOP' | 'MIDDLE' | 'BOTTOM', frame: FrameSize) {
  return atHeight(position === 'TOP' ? 430 : position === 'MIDDLE' ? 1210 : 1130, frame);
}

/** A sticker on the clip's frame: which emoji, when (finished timeline) and where. */
export interface PlacedSticker { code: string; atSec: number; durationSec: number; x: number; y: number; sizePx: number }

/** The stickers a render draws for these sentences, centred above the style's caption position. Shared with the editor. */
export function placeStickers(sentences: readonly TimedSpeechCue[], durationSec: number, position: 'TOP' | 'MIDDLE' | 'BOTTOM',
  frame: FrameSize = VERTICAL_FRAME): PlacedSticker[] {
  return chooseStickers(sentences, durationSec)
    .map((sticker) => ({ ...sticker, x: (frame.width - STICKER_PX) / 2, y: stickerTop(position, frame), sizePx: STICKER_PX }));
}

/** The emoji files available for stickers (`CLIP_EMOJI_DIR`), or null when colour emoji are not bundled. */
export async function stickerDirectory() {
  const dir = process.env['CLIP_EMOJI_DIR']?.trim();
  if (!dir) return null;
  try {
    await stat(join(dir, `${STICKER_CODES[0]}.png`));
    return dir;
  } catch {
    return null;
  }
}

/**
 * Sound effects for a style, planned from the finished clip's speech (`planSoundDesign`): none, a few
 * quieter ones (SUBTLE) or the full set (PUNCHY). The loud moment the analysis found for an automatic clip
 * (stored as its first cue) becomes a boom; everything is on the finished timeline (after pause removal).
 */
function styledSfxCues(clip: ClipJob, spec: EditingStyleSpec, timeline: {
  sentences: readonly TimedSpeechCue[]; durationSec: number; keywords: readonly string[]; punchIns: readonly number[];
  onTimeline: (t: number) => number | null;
  /** The clip opens on its first word (zoom rhythm on). */
  hookHit?: boolean;
  /** Cards, stickers and cutaways that appear, each with its own sound. */
  events?: readonly SoundEvent[];
}): SfxCue[] {
  if (spec.audio.sfx === 'OFF') return [];
  const loudMoments = clip.automationSourceKey
    ? (JSON.parse(clip.sfxCuesJson) as SfxCue[]).flatMap((cue) => {
      const at = timeline.onTimeline(cue.atSec);
      return at === null ? [] : [at];
    })
    : [];
  const planned = planSoundDesign({
    cues: timeline.sentences, durationSec: timeline.durationSec, keywords: timeline.keywords, loudMoments,
    punchIns: timeline.punchIns, profile: spec.audio.sfx, hookHit: timeline.hookHit ?? false, events: timeline.events ?? [],
  });
  return spec.audio.sfx === 'SUBTLE'
    ? planned.map((cue) => ({ ...cue, gainDb: (cue.gainDb ?? SFX_PRESETS[cue.preset].defaultGainDb) - 6 }))
    : planned;
}

/**
 * What appears on screen and gets its own sound: number cards (an amount of money clinks), stickers and the
 * start of each cutaway. Shared with tests; everything is on the finished timeline.
 */
export function soundEvents(cards: readonly StatCard[], stickers: readonly { atSec: number }[], cutaways: readonly { startSec: number }[]): SoundEvent[] {
  return [
    ...cards.map((card) => ({ kind: /^[$£€]/.test(card.text) ? 'MONEY' as const : 'CARD' as const, atSec: card.atSec })),
    ...stickers.map((sticker) => ({ kind: 'STICKER' as const, atSec: sticker.atSec })),
    ...cutaways.map((cutaway) => ({ kind: 'CUTAWAY' as const, atSec: cutaway.startSec })),
  ].sort((a, b) => a.atSec - b.atSec);
}

interface ProducedMedia {
  /** The editing style this render used (null spec: plain caption preset), to keep with the clip. */
  style: { id: string | null; spec: EditingStyleSpec | null };
  objectKey: string;
  thumbnailKey: string | null;
  captionUpdate: { assScript: string; transcript: string } | undefined;
  qualityIssue: string | undefined;
  /** Length of the finished video (shorter than the cut when pauses were removed). */
  durationSec: number;
  /** Logos a vision model saw in the finished video; null when not checked. */
  footageLogos: SeenLogo[] | null;
  /** Parts of the edit that were left out (missing files, providers not set up), for the clip's log. */
  notes: string[];
  /** Editorial checks measured from the edit plan (reviewEdit), stored with the clip. */
  editReview?: EditCheck[];
  /** Where viewers may swipe away, per second (mapRetentionRisk), stored with the clip. */
  retentionRisk?: RetentionRisk;
  timing?: VersionTiming;
  /** The shape the style asked for, when `styleShape` was set and the style names one. */
  format?: OutputFormat;
}

/**
 * Whether a style that reframes on every phrase (a zoom rhythm) fills a vertical frame from the picture's centre.
 * Talk and IRL clips do; gameplay keeps its whole picture for the HUD; a crop box, a facecam, manual framing, the
 * two-speaker split or speaker framing already decide the framing. Shared with the editor preview.
 */
export function reframeFillsFrame(input: {
  rhythm: string | undefined; contentType: string; frame: FrameSize; framedOtherwise: boolean;
}) {
  return Boolean(input.rhythm && input.rhythm !== 'OFF') && input.contentType !== 'GAMEPLAY'
    && !isLandscape(input.frame) && !input.framedOtherwise;
}

/** The clip's crop box, when a person set one and it is still valid. */
export function cropOf(clip: Pick<ClipJob, 'cropJson'>): CropBox | null {
  if (!clip.cropJson) return null;
  const parsed = CropBoxSchema.safeParse(JSON.parse(clip.cropJson));
  return parsed.success ? parsed.data : null;
}


export const DEFAULT_RENDER_FAILURE = 'Could not make this clip. Try again.';

/**
 * Download the clip's source, render it with captions, verify the result and store the MP4 and a still
 * frame. Writes nothing to the clip itself; `stage.message` says what was being done when it throws.
 */
export async function produceClipMedia(
  prisma: PrismaClient, clip: ClipJob, storage: S3StorageConfig, directory: string, stage: RenderStage,
  overrides: RenderOverrides = {},
): Promise<ProducedMedia> {
  // A render always starts from the cut in the source; a stored shorter length is an earlier edit's result.
  clip = { ...clip, durationSec: Math.round((clip.endSec - clip.startSec) * 1000) / 1000 };
  let qualityIssue: string | undefined;
  const notes: string[] = [];
  // How long each step took, logged once per render so slow steps are visible in the worker log.
  const timings: Record<string, number> = {};
  let stepStarted = Date.now();
  const step = (name: string) => {
    timings[name] = Date.now() - stepStarted;
    stepStarted = Date.now();
  };
  const source = join(directory, 'source.mp4');
  const output = join(directory, 'output.mp4');
  const sourceKey = clip.automationSourceKey ?? buildTenantClipObjectKey(clip.workspaceId, clip.id, 'source.mp4');
  const sourceKeys = clip.sourceSectionUrl ? [] : sourceChunkKeys(sourceKey, clip.sourceChunkCount);
  // Work taken from the section cache instead of being done again (logged with the step times).
  const reused: string[] = [];
  // Where source.mp4 starts in the recording: a cached section may start earlier than this clip's own.
  let offset = clip.sourceOffsetSec;
  let sectionCache: 'HIT' | 'MISS' | null = null;
  // Seconds of the clip's picture the downloaded section does not have.
  let missingSec = 0;
  if (clip.sourceSectionUrl && overrides.section) {
    await copyFile(overrides.section.path, source);
    offset = overrides.section.startSec;
    sectionCache = 'HIT';
  } else if (clip.sourceSectionUrl) {
    stage.message = SECTION_DOWNLOAD_FAILURE;
    const section = await fetchSection(storage, clip.sourceSectionUrl, clip.sourceOffsetSec, clip.endSec + 1, directory,
      { live: clip.liveWindowIndex !== null && clip.liveWindowIndex !== undefined, needSec: clip.endSec });
    offset = section.startSec;
    missingSec = section.missingSec;
    sectionCache = section.cached ? 'HIT' : 'MISS';
    stage.message = DEFAULT_RENDER_FAILURE;
  }
  let downloaded = 0;
  // A large upload is one stored file: only this clip's part of it is fetched.
  if (sourceKeys.length === 1 && isUploadedOriginal(sourceKeys[0]!) && await originalGone(storage, sourceKeys[0]!)) {
    stage.message = ORIGINAL_REMOVED_MESSAGE;
    throw new Error('The uploaded original was removed');
  }
  const onlyKey = sourceKeys.length === 1 && clip.automationSourceKey ? sourceKeys[0]! : null;
  if (onlyKey && await storedSize(storage, onlyKey) > MAX_SOURCE_BYTES) {
    offset = await cutStoredSection(storage, onlyKey, clip.sourceOffsetSec, clip.startSec, clip.endSec, source, directory);
    sourceKeys.length = 0;
  }
  for (const [index, key] of sourceKeys.entries()) {
    const target = sourceKeys.length === 1 ? source : join(directory, `part-${index}.mp4`);
    downloaded += await downloadSource(storage, key, target, MAX_SOURCE_BYTES - downloaded);
  }
  if (sourceKeys.length > 1) {
    await writeFile(join(directory, 'parts.txt'), sourceKeys.map((_, index) => `file 'part-${index}.mp4'`).join('\n'));
    await promisify(execFile)('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0',
      '-protocol_whitelist', 'file', '-i', 'parts.txt', '-c', 'copy', 'source.mp4'],
    { cwd: directory, timeout: cpuStepMs(120_000), maxBuffer: 256 * 1024 });
  }
  step('download');
  const creator = await prisma.creatorAccount.findUnique({
    where: { id: clip.creatorId, workspaceId: clip.workspaceId },
    select: {
      facecamCropJson: true, requiredTopicsJson: true, spokenLanguage: true, editingStyleId: true, displayName: true,
    },
  });
  const recording = clip.sourceVideoId
    ? await prisma.channelVideo.findUnique({ where: { id: clip.sourceVideoId }, select: { analysisCostJson: true, spokenLanguage: true } }) : null;
  const language = clipLanguage(recordingLanguage(recording?.spokenLanguage, creator?.spokenLanguage), recording?.analysisCostJson);
  const style = await styleForClip(prisma, clip, creator?.editingStyleId);
  const look = style.spec;
  const signal = soloFraming(look);
  const keywords = creator ? JSON.parse(creator.requiredTopicsJson) as string[] : [];
  // A person's crop box replaces automatic framing: the boxed area fills the vertical frame.
  const cropBox = cropOf(clip);
  const configuredCrop = creator?.facecamCropJson
    ? CreateCreatorRequestSchema.shape.facecamCrop.parse(JSON.parse(creator.facecamCropJson))
    : undefined;
  // A wide retry keeps the full scene: no inferred facecam crop and no speaker push-in.
  const wide = clip.framingMode === 'WIDE';
  // A clip made by hand has its facecam looked for here. An automatic one has the whole picture read first (speaker
  // framing), which tells a streamer's webcam from somebody sitting at the side of a conversation.
  const facecamLayout = clip.layout === 'SPLIT_FACECAM_BOTTOM' || clip.layout === 'PIP_FACECAM';
  const inferFacecam = facecamLayout && !wide && !clip.automationSourceKey;
  // The creator's saved facecam box is for their gameplay: an automatic talk or IRL clip has no corner webcam to cut out.
  const useConfigured = configuredCrop && (!clip.automationSourceKey || clip.contentType === 'GAMEPLAY');
  let facecamCrop = cropBox || clip.automationSourceKey ? undefined : configuredCrop ?? (inferFacecam
    ? await detectFacecam(source, clip.startSec - offset, clip.endSec - offset)
    : undefined);
  const speakerShots: FramingShot[] = [];
  let speakerFaces: number[] = [];
  let people: readonly [number, number] | null | undefined;
  const heardAs = clip.contentType;
  const twoSpeaker = clip.layout === 'TWO_SPEAKER_SPLIT';
  // Manual framing from the editor replaces speaker framing.
  const manual = overrides.reframe?.points.length && !cropBox && !facecamCrop && !useConfigured ? manualShot(overrides.reframe.points, clip.durationSec) : null;
  if (manual) speakerShots.push(manual);
  // A wide retry runs it too, for where the people are (its steady crop); it does not follow them shot by shot.
  if (!manual && (clip.automationSourceKey || twoSpeaker) && !cropBox && !facecamCrop && process.env.FACECAM_YUNET_MODEL) {
    const script = fileURLToPath(new URL('../../../scripts/speaker-framing.py', import.meta.url));
    try {
      // The same cut of the same recording with the same voices always frames the same way.
      const framingKey = clip.sourceSectionUrl ? `${sectionCacheFolder(clip.sourceSectionUrl)}framing/${signal ? 'solo-' : ''}${FRAMING_CACHE_VERSION}-${Math.round(clip.startSec * 1000)}-${
        Math.round(clip.endSec * 1000)}-${createHash('sha256').update(clip.speakerTurnsJson).digest('hex').slice(0, 16)}.json` : null;
      const model = process.env.FACECAM_YUNET_MODEL;
      const { value: { stdout }, cached } = await cachedResult(storage, framingKey, async () => {
        const { stdout: printed } = await promisify(execFile)(process.env.YOUTUBE_SOURCE_PYTHON || 'python3', [
          script, model, source, String(clip.startSec - offset),
          String(clip.endSec - offset),
          // Diarized turns let the script match each voice to one face across the whole clip.
          ...(signal ? ['--solo'] : clip.speakerTurnsJson !== '[]' ? [await writeTurns(directory, clip.speakerTurnsJson)] : []),
        ], { timeout: cpuStepMs(40_000) });
        return { stdout: printed };
      });
      if (cached) reused.push('framing');
      const framing = parseSpeakerFraming(stdout);
      people = framing.extent;
      if (clip.automationSourceKey && !twoSpeaker) {
        const seen = framedByPicture(clip, framing);
        // From here on the clip is framed as what it shows; `heardAs` keeps what it sounded like.
        clip = { ...clip, contentType: seen.contentType };
        facecamCrop = seen.webcam;
      }
      if (!wide && !facecamCrop && (twoSpeaker || clip.contentType !== 'GAMEPLAY')) {
        speakerFaces = framing.faces;
        // The split shows both faces all the time, so it never cuts to one of them.
        if (!(twoSpeaker && speakerFaces.length === 2)) speakerShots.push(...framing.shots);
      }
    } catch (error) {
      // Wide framing preserves the scene when speaker evidence is unavailable.
      warnOnce('Speaker framing', error);
    }
  }
  // The creator's own box is more exact than the one found.
  if (clip.automationSourceKey && configuredCrop && !cropBox && !manual && clip.contentType === 'GAMEPLAY') {
    facecamCrop = configuredCrop;
    speakerShots.length = 0;
  }
  step('framing');
  // An automatic talk or IRL clip with no facecam and no speaker found to follow fills the vertical frame from the
  // centre, instead of showing the whole recording as a thin strip between blurred bands. Gameplay keeps the whole
  // picture (its HUD sits at the edges), and a wide retry keeps it on purpose.
  const autoFill = Boolean(clip.automationSourceKey) && clip.contentType !== 'GAMEPLAY' && !wide && !cropBox && !facecamCrop
    && !manual && !twoSpeaker && speakerShots.length === 0;
  // New versions and exact frames inherit the source track only for the same recording interval.
  const prior = clip.outputMp4Path && !overrides.styleShape ? await prisma.clipVersion.findUnique({
    where: { clipId_version: { clipId: clip.id, version: clip.currentVersion } }, select: { editSpecJson: true },
  }) : null;
  const previous = prior ? readVersionSpec(prior) : null;
  const timing = previous?.startSec === clip.startSec && previous.endSec === clip.endSec ? previous.timing : undefined;
  let sourceCues = timing?.speech ?? null;
  if (sourceCues && !overrides.userCaptions && heardInWrongScript(sourceCues, language)) sourceCues = null;
  const model = clip.automationSourceKey && finalCaptionModel();
  // Before snapshots existed, the source words were stored only in the recording cache.
  if (!sourceCues && overrides.userCaptions && model && clip.sourceSectionUrl) {
    const key = clipCaptionCacheKey(clip.sourceSectionUrl, clip.startSec, clip.endSec, model, language);
    try {
      const response = await fetch(createPresignedS3Url({ config: storage, method: 'GET', objectKey: key }),
        { redirect: 'error', signal: AbortSignal.timeout(10_000) });
      if (response.ok) sourceCues = await response.json() as TimedSpeechCue[];
    } catch (error) { warnOnce('Source timing cache', error); }
  }
  const captionModel = !overrides.userCaptions && !sourceCues && model;
  const captionStyle = clip.captionStyle as CaptionStyleId;
  // An editor version names its own frame; a first render takes the style's shape.
  const styleFormat = !overrides.frame && overrides.styleShape ? look?.format : undefined;
  const frame = overrides.frame ?? (styleFormat ? frameSizeOf(styleFormat) : VERTICAL_FRAME);
  speakerShots.splice(0, speakerShots.length, ...shotsForFrame(speakerShots, frame));
  // A style that reframes on every phrase fills the frame too, even after a wide retry: its zooms and captions
  // need the picture, not a strip between blurred bands (reframeFillsFrame).
  // A wide retry of a talk or IRL clip: one steady crop on the people (wideRetryCrops).
  const steadyCrop = !cropBox && wideRetryCrops(clip, { framedOtherwise: Boolean(facecamCrop || manual || twoSpeaker), frame })
    ? steadyPeopleCrop(people, await sourceAspect(source), frame) : null;
  if (steadyCrop) notes.push('Kept one steady crop on the people after an earlier attempt failed.');
  const fillFrame = autoFill || steadyCrop !== null || reframeFillsFrame({
    rhythm: look?.motion.zoomRhythm, contentType: clip.contentType, frame,
    framedOtherwise: Boolean(cropBox || facecamCrop || manual || twoSpeaker || speakerShots.length),
  });
  // Two people stacked would lose half of each face in a canvas card: those moments keep the wide picture.
  if (sceneCanvas(look, { split: false, facecam: facecamCrop !== undefined }, frame)) speakerShots.splice(0, speakerShots.length, ...soloShots(speakerShots));
  const { split, facecamSplit, letterboxed } = captionFrame(clip, { cropped: cropBox !== null || fillFrame, facecam: facecamCrop !== undefined, speakerFaces: speakerFaces.length }, frame);
  // Colour emoji as stickers when the style asks for emoji and the worker has them; plain symbols otherwise.
  const emojiDir = look?.captions.enabled && look.captions.emoji ? await stickerDirectory() : null;
  // The editor builds its preview captions from the same scene (editor-captions.ts).
  const wideScale = reframeWideScale({
    rhythm: look?.motion.zoomRhythm, contentType: clip.contentType, frame, letterboxed,
    pip: clip.layout === 'PIP_FACECAM' && facecamCrop !== undefined, people,
  });
  const wideFocus = wideFocusX(wideScale, people);
  const scene: CaptionScene = { look, captionStyle, keywords, stickers: emojiDir !== null, split, facecamSplit, letterboxed, speakerShots, frame, wideScale,
    canvas: sceneCanvas(look, { split, facecam: facecamCrop !== undefined }, frame) };
  const place = (ass: string) => placeClipCaptions(ass, scene);
  const captionsFor = (cues: readonly TimedSpeechCue[]) => clipCaptionAss(cues, scene);
  let captionUpdate: { assScript: string; transcript: string } | undefined = overrides.userCaptions
    ? { assScript: captionsFor(overrides.userCaptions), transcript: overrides.userCaptions.map(({ text }) => text).join(' ') }
    : undefined;
  let timedCues = overrides.userCaptions ? undefined : sourceCues ?? undefined;
  const segment = { startSec: clip.startSec - offset, endSec: clip.endSec - offset };
  if (captionModel) {
    // Captions are timed from the clip's own audio before the video is made, so the clip is encoded once.
    // The audio goes through the same resample and trim as the render, so the clocks match.
    stage.message = 'Could not generate timed subtitles from the clip audio.';
    const hearClip = async () => {
      await promisify(execFile)('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file', '-i', 'source.mp4',
        '-vn', '-af', `aresample=async=1:first_pts=0,atrim=start=${segment.startSec}:end=${segment.endSec},asetpts=PTS-STARTPTS`,
        '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', 'clip-audio.wav'],
      { cwd: directory, timeout: cpuStepMs(120_000), maxBuffer: 256 * 1024 });
      return transcribeSpeech(directory, 'clip-audio.wav', captionModel, clip.durationSec, undefined, language);
    };
    // The same cut of the same recording gives the same words: a version that changes only the look reuses them.
    // Analysis seeds this with the words it already timed precisely when it refined the moment (source-automation.ts).
    const captionKey = clip.sourceSectionUrl
      ? clipCaptionCacheKey(clip.sourceSectionUrl, clip.startSec, clip.endSec, captionModel, language) : null;
    const { value: cues, cached } = await cachedResult(storage, captionKey, async () => {
      // A clip made while live has no transcript of its own yet.
      if (!clip.sourceVideoId || clip.liveWindowIndex != null) return hearClip();
      let manifest: SourceTranscript | null = null;
      let sameLanguage = false;
      try {
        const row = await prisma.transcript.findFirst({ where: { workspaceId: clip.workspaceId, channelVideoId: clip.sourceVideoId }, select: { objectKey: true, language: true } });
        const { readTranscript } = await import('./source-automation.js');
        manifest = row ? await readTranscript(storage, row.objectKey) : null;
        // Someone who corrects the video's language wants it heard again.
        sameLanguage = clipLanguage(row?.language, manifest?.cost) === language;
      } catch (error) {
        warnOnce('Recording transcript', error);
      }
      const saved = sameLanguage ? savedClipWords(manifest?.highlights ?? [], clip.startSec, clip.endSec, captionModel) : null;
      if (saved && !heardInWrongScript(saved, language)) {
        reused.push('analysis-words');
        return saved;
      }
      const heard = await hearClip();
      try {
        return (manifest?.source === 'CAPTIONS' ? clipWordsFromCaptions(manifest.cues, heard, clip.startSec, clip.endSec) : null) ?? heard;
      } catch (error) {
        warnOnce('Platform caption words', error);
        return heard;
      }
    });
    if (cached) reused.push('captions');
    sourceCues = timedCues = cues;
    step('transcribe');
  }
  if (timedCues) {
    const cues = timedCues;
    // Music, a crowd or a language the recogniser misses: the clip is made without captions and a person decides.
    const unheard = !cues.length && heardAs !== 'GAMEPLAY';
    if (unheard) notes.push('Heard no words, so the clip has no captions.');
    qualityIssue = (unheard ? NO_SPEECH_ISSUE : undefined) ?? reviewCaptionTiming(cues, clip.durationSec) ??
      (cues.some(cue => containsDevanagari(cue.text)) && await hasCaptionFont(DEVANAGARI_CAPTION_FONT, 'hi') === false
        ? `Devanagari captions need the ${DEVANAGARI_CAPTION_FONT} font (Debian fonts-noto-core).` : undefined) ??
      (look?.captions.enabled ? await missingDisplayFont(look) ?? undefined : undefined);
    captionUpdate = { assScript: captionsFor(cues), transcript: unheard ? clip.transcript : cues.map(({ text }) => text).join(' ') };
    // Brand and campaign checks run in the campaign engine on `clip.ready`, against the new transcript.
    stage.message = DEFAULT_RENDER_FAILURE;
  }
  // Jump cuts: pauses come out, and everything timed on the clip moves onto the shorter timeline.
  const transitionKind = look?.motion.transition ?? 'CUT';
  const rhythm = look?.motion.zoomRhythm ?? 'OFF';
  // The pause plan is also the clip's sound map: the trim to the first and last word keeps a reaction it shows.
  const transitionSec = TRANSITION_SEC[transitionKind];
  let soundParts = timing?.transitionSec === transitionSec ? timing.sound : null;
  if (!soundParts && (look?.motion.removePauses || rhythm !== 'OFF')) {
    try {
      // The same cut of the same recording has the same pauses; the editor reads this plan to skip them too.
      const { value, cached } = await cachedResult(storage, pauseCacheKey(clip, TRANSITION_SEC[transitionKind]),
        () => planPauseCuts(directory, segment, clip.durationSec, TRANSITION_SEC[transitionKind]));
      if (cached) reused.push('pauses');
      soundParts = value;
    } catch (error) {
      warnOnce('Pause detection', error);
      if (look?.motion.removePauses) notes.push('Pauses were not removed: the audio could not be checked.');
    }
    step('pauses');
  }
  // One plan for the cut, shared with the editor preview and the timeline export (planEditTimeline): typed
  // captions and the recogniser's words go through the same filler removal and trim, so fixing a word or a comma
  // never changes the clip's length.
  const timeline = planEditTimeline({
    durationSec: clip.durationSec,
    pauseParts: look?.motion.removePauses ? soundParts : null,
    sound: soundParts,
    cuts: overrides.cuts ?? [],
    cues: timedCues ?? overrides.userCaptions ?? null, sourceCues,
    removeFillers: look?.motion.removeFillers ?? false,
    zoomRhythm: rhythm,
    transitionSec: TRANSITION_SEC[transitionKind],
    // A cold open only when the look asks for one (never by default). The editor tunes the clip's own copy of
    // the look, so one clip can have it without the style.
    coldOpen: look?.motion.coldOpen ?? false,
    keywords,
  });
  if (!timeline) throw new Error('Nothing is left of the clip after the cuts');
  const { parts, cut, blendSec } = timeline;
  if (timeline.fillersCut) notes.push(`Removed ${timeline.fillersCut} filler ${timeline.fillersCut === 1 ? 'word' : 'words'}.`);
  if (timeline.trimmedSec) notes.push('Started on the first word and ended just after the last (keeping any reaction).');
  const finalDuration = timeline.durationSec;
  // The clip proper starts after any cold open; every join, the cold open's included, is a transition.
  const joins = partOffsets(timeline.segments, blendSec).slice(1);
  if (timeline.coldOpen) {
    const repeatSec = Math.round(timeline.bodyOffsetSec * 10) / 10;
    notes.push(`Opened with a ${repeatSec} s repeat of the clip's peak line, then played the clip in order.`);
  }
  if (cut) speakerShots.splice(0, speakerShots.length, ...shotsOnTimeline(speakerShots, timeline));
  const redPodcast = look?.templates?.studio === 'RED' && frame.width === 1080 && frame.height === 1920 &&
    !manual && !split && !overrides.texts?.length && finalDuration >= 8;
  if (redPodcast && letterboxed && speakerShots.length) {
    const at = timeline.beats.find(beat => beat.kind === 'PEAK')?.startSec;
    speakerShots.splice(0, speakerShots.length, ...redPodcastShots(soloShots(speakerShots), finalDuration, signal ? undefined : at));
    if (captionUpdate && timeline.finishedCues) captionUpdate.assScript = captionsFor(timeline.finishedCues);
  }
  if (timeline.cues?.length && timeline.finishedCues && captionUpdate && (cut || timeline.fillersCut)) {
    captionUpdate = { assScript: captionsFor(timeline.finishedCues), transcript: timeline.cues.map(({ text }) => text).join(' ') };
  }
  const stillAt = overrides.still ? timeline.toFinished(overrides.still.atSec) : null;
  if (overrides.still && stillAt === null) throw new FrameCutError();
  const plainCues = alignTranscriptToSpeechWindows(clip.transcript, [{ startSec: 0, endSec: finalDuration }]);
  const sentences = timeline.finishedCues ?? spreadSentences(clip.transcript, finalDuration);
  // Media from the workspace's library and cutaway footage come first: the cutaways decide which moments
  // carry the other effects.
  let library: Awaited<ReturnType<typeof fetchLibraryAudio>> = { music: null, sfxSamples: {}, skipped: [] };
  let brolls: BrollInsert[] = [];
  if (look) {
    library = await fetchLibraryAudio(prisma, clip, look, directory, storage, downloadSource);
    if ((look.templates?.studio || look.templates?.sequence) && look.audio.sfx !== 'OFF') {
      library.sfxSamples = await studioSamples(directory,library.sfxSamples,signal);
    }
    // The workspace's own recorded effects win; bundled ones fill the other kinds.
    library = { ...library, sfxSamples: { ...(await bundledSfxSamples(directory, library.sfxSamples)), ...library.sfxSamples } };
    const context = !!look.motion.contextPanels;
    const enabled = !context || (redPodcast && !!timeline.finishedCues && look.captions.position === 'BOTTOM'
      && !look.templates?.hookTitle && !look.templates?.lowerThird && !look.templates?.endCard && !look.templates?.statCards);
    const found = await fetchBroll(prisma, clip, enabled ? look.motion.broll ?? 0 : 0, sentences, finalDuration, directory, storage, downloadSource, context);
    brolls = found.inserts;
    if (signal && enabled && !brolls.length && look.motion.broll) {
      try { brolls = await signalInserts(directory,sentences,finalDuration,look.motion.broll); }
      catch (error) { warnOnce('Source footage',error); }
    }
    if (!signal && context && enabled && !brolls.length && look.motion.broll && clip.sourceVideoId &&
        clip.liveWindowIndex == null && process.env['FACECAM_YUNET_MODEL']) {
      try {
        const row = await prisma.transcript.findFirst({ where: { workspaceId: clip.workspaceId, channelVideoId: clip.sourceVideoId } });
        if (row) {
          const { readTranscript } = await import('./source-automation.js');
          const manifest = await readTranscript(storage, row.objectKey);
          if (!manifest) throw new Error('Recording transcript unavailable');
          const window = visualWindow(manifest.cues, sentences, clip.startSec, clip.endSec, manifest.durationSec);
          if (window && !manifest.segment) {
            let media = source, origin = offset;
            if (clip.sourceSectionUrl) {
              const subdir = await mkdtemp(join(directory, 'visuals-'));
              origin = (await fetchSection(storage, clip.sourceSectionUrl, window.start, window.end, subdir)).startSec;
              media = join(subdir, 'source.mp4');
            }
            if (origin <= window.start) {
              const spans = await detectVisuals(media, window.start - origin, window.end - window.start);
              brolls = await episodeInserts({ source: media, directory, offset: origin, clipStart: clip.startSec,
                clipEnd: clip.endSec, duration: finalDuration, transcript: manifest.cues, speech: sentences,
                spans, count: look.motion.broll });
            }
          }
        }
      } catch (error) {
        warnOnce('Episode inserts', error);
        notes.push('Could not prepare extra footage. Kept the conversation.');
      }
    }
    if (context && enabled && look.motion.broll && !brolls.length) {
      try {
        brolls = await motionInsert(directory, sentences, finalDuration);
      } catch (error) {
        warnOnce('Motion graphic', error);
        notes.push('Skipped a motion graphic and kept the speaker.');
      }
    }
    notes.push(...[...library.skipped, ...found.skipped].map((what) => `Left out ${what}.`));
    step('media');
  }
  const cutaways = brolls.map((insert) => ({ startSec: insert.atSec, endSec: insert.atSec + insert.durationSec }));
  const panels = brolls.flatMap(b => b.panel ? [b.panel] : []);
  // Zooms follow sentence timings: timed speech, typed captions, or estimates from the transcript.
  // With a zoom rhythm the framing cuts on every phrase (punch-ins included); otherwise a few punch-ins.
  // One emphasis at a time: a cutaway, then a punch-in, then a sticker (coordinateEmphasis).
  // Story beats from the finished words (planStoryBeats): the peak gets the punch-in, and the plan is stored with
  // the version. Estimated sentence timings are too rough to time beats, so those clips have none.
  // The timeline plans them on the clip proper, so a cold open's repeated line does not count twice.
  const beats = timeline.finishedCues ? timeline.beats : [];
  const peak = beats.find((beat) => beat.kind === 'PEAK') ?? null;
  const plannedShots = look ? planZoomRhythm(sentences, finalDuration, { rhythm, punchZoom: look.motion.punchInZoomPct / 100, keywords, peak }) : [];
  const emphasis = coordinateEmphasis({
    zoomShots: plannedShots,
    punchIns: look && !plannedShots.length ? choosePunchIns(sentences, finalDuration, look.motion, keywords, peak) : [],
    stickers: emojiDir && look ? placeStickers(sentences, finalDuration, look.captions.position, frame) : [],
  }, cutaways);
  const { zoomShots, punchIns } = zoomsForScene(emphasis, scene);
  // Numbers said on the finished timeline pop up on cards, one emphasis at a time: clear of cutaways and stickers.
  const statCards = statCardsFor(look?.templates, timeline.finishedCues, finalDuration, [
    ...cutaways, ...emphasis.stickers.map((s) => ({ startSec: s.atSec, endSec: s.atSec + s.durationSec })),
  ]);
  // Strong phrases that take the whole frame, clear of everything else drawn over the clip.
  const cardsLook = look?.templates?.wordCards;
  const wordCards = cardsLook && timeline.finishedCues ? chooseWordCards(timeline.finishedCues, finalDuration, {
    ...cardsLook, keywords, peak, avoid: [...cutaways, ...[...emphasis.stickers, ...statCards].map((s) => ({ startSec: s.atSec, endSec: s.atSec + s.durationSec })),
      ...(overrides.texts ?? []).map(({ startSec, endSec }) => ({ startSec, endSec })),
      ...(look.templates?.hookTitle || look.templates?.studio || look.templates?.sequence ? [{ startSec: 0, endSec: 4 }] : [])],
  }) : [];
  // A style plans its effects on the finished timeline; without one, the clip's own cues are moved onto it.
  let sfxCues: SfxCue[] | undefined = look ? styledSfxCues(clip, look, {
    sentences, durationSec: finalDuration, keywords,
    punchIns: zoomShots.length ? punchShotStarts(zoomShots) : punchIns.map((p) => p.startSec),
    onTimeline: timeline.toFinished,
    hookHit: zoomShots.length > 0,
    events: soundEvents(statCards, stickersForScene(emphasis.stickers, scene), cutaways),
  }) : clip.automationSourceKey ? JSON.parse(clip.sfxCuesJson) as SfxCue[] : undefined;
  // A soft hit as each card arrives.
  if (wordCards.length && sfxCues && look?.audio.sfx !== 'OFF') {
    for (const { atSec } of wordCards) {
      if (!sfxCues.some((cue) => Math.abs(cue.atSec - atSec) < 0.4)) sfxCues.push({ preset: cardsLook!.look === 'CUT' ? 'BOOM' : 'WHOOSH', atSec, gainDb: -14 });
    }
  }
  if (redPodcast && look.audio.sfx === 'SUBTLE') sfxCues = redPodcastSound(finalDuration, peak?.startSec);
  if (panels.length && sfxCues && look?.audio.sfx !== 'OFF') sfxCues = contextSound(sfxCues, panels);
  if (cut && sfxCues) {
    if (!look) {
      sfxCues = sfxCues.flatMap((cue) => {
        const at = timeline.toFinished(cue.atSec);
        return at === null ? [] : [{ ...cue, atSec: at }];
      });
    }
    // A soft whoosh under each visible transition.
    if (transitionKind !== 'CUT' && look?.audio.sfx !== 'OFF') {
      for (const offset of joins) sfxCues.push({ preset: 'WHOOSH', atSec: Math.max(0, offset - 0.05), gainDb: -18 });
    }
  }
  const rules = look?.templates?.sequence;
  const sequence = rules && timeline.finishedCues && !manual && !split && !overrides.texts?.length &&
    frame.width === 1080 && frame.height === 1920 && look?.captions.position === 'BOTTOM' &&
    !look.templates?.hookTitle && !look.templates?.lowerThird && !look.templates?.endCard && !look.templates?.studio
    ? planSequence(rules,timeline.finishedCues,finalDuration,[
        ...cutaways,...punchIns,...zoomShots.filter(z=>z.zoom>1.001),
        ...[...statCards,...emphasis.stickers].map(s=>({startSec:s.atSec,endSec:s.atSec+s.durationSec})),
        {startSec:0,endSec:timeline.bodyOffsetSec},
      ]) : [];
  if (sequence.length && letterboxed && timeline.finishedCues) {
    speakerShots.splice(0,speakerShots.length,...sequenceShots(speakerShots,sequence));
    if (captionUpdate) captionUpdate.assScript = captionsFor(timeline.finishedCues);
  }
  if (rules) {
    sfxCues = sequenceSound(sequence, rules.sound && clip.enableSfx && look?.audio.sfx !== 'OFF');
    notes.push(sequence.length ? `Matched ${sequence.length} spoken cues for this preset.` : 'No eligible spoken cue for this preset.');
  }
  const displayTitle = signal ? signalTitle(sentences,clip.title) : clip.title;
  if (signal && redPodcast && look?.audio.sfx !== 'OFF') {
    sfxCues = signalSound(panels, displayTitle.length<=42 && /^[\p{Script=Latin}\p{N}\p{P}\p{Z}\p{Sc}]+$/u.test(displayTitle));
  }
  let templateFile: string | null = null;
  // Template graphics and the editor's text boxes share one ASS layer above the captions.
  const overlay = buildTemplateAss(look?.templates, {
    title: displayTitle, sourceStory: signal, creatorName: creator?.displayName ?? '', durationSec: finalDuration, highlightColor: look?.captions.highlightColor,
    statCards, wordCards, captionPosition: look?.captions.position, beats, speech: timeline.finishedCues ?? [],
    seamCaptions: split || look?.captions.position === 'MIDDLE', panels, sequence,
    texts: textsOnTimeline(overrides.texts ?? [], cut ? parts : null, blendSec, frame, timeline.bodyOffsetSec),
  }, frame);
  if (overlay) {
    await writeFile(join(directory, TEMPLATE_ASS_FILE), overlay, 'utf8');
    templateFile = TEMPLATE_ASS_FILE;
  }
  const stickers: StickerOverlay[] = [];
  if (emojiDir && look) {
    for (const sticker of stickersForScene(emphasis.stickers, scene)) {
      const file = `sticker-${sticker.code}.png`;
      try {
        await copyFile(join(emojiDir, `${sticker.code}.png`), join(directory, file));
        stickers.push({ ...sticker, file });
      } catch { /* an emoji that is not bundled is left out */ }
    }
  }
  // What can be judged from the plan itself (reviewEdit): the hook, framing, how often the picture changes,
  // the ending and caption pace. Shown on the clip page; it does not hold the clip back.
  const followsSpeaker = Boolean((clip.automationSourceKey && !fillFrame) || (twoSpeaker && !split) || manual);
  const closeUps = [
    ...cutaways,
    ...(followsSpeaker ? speakerShots.map((shot) => ({ startSec: shot.start, endSec: shot.end })) : []),
  ];
  const visualChanges = [
    ...(cut ? joins : []),
    ...zoomShots.filter((shot, index) => index > 0 && shot.zoom !== zoomShots[index - 1]!.zoom).map((shot) => shot.startSec),
    ...punchIns.flatMap((punch) => [punch.startSec, punch.endSec]),
  ];
  const editReview = reviewEdit({
    durationSec: finalDuration,
    finishedCues: timeline.finishedSpeech,
    letterboxed: letterboxed && !fillFrame && !cropBox && !facecamCrop,
    closeUps,
    gameplay: clip.contentType === 'GAMEPLAY',
    visualChanges,
    wordsPerPage: look?.captions.enabled ? look.captions.wordsPerLine * look.captions.lines : 0,
  });
  // Where viewers may swipe away, second by second (mapRetentionRisk). From the plan here; the finished-video QA
  // below adds the measured silence and dead picture when it runs.
  const riskInput = {
    durationSec: finalDuration, finishedCues: timeline.finishedSpeech,
    visualChanges: [...visualChanges, ...closeUps.flatMap((range) => [range.startSec, range.endSec])],
  };
  let retentionRisk = mapRetentionRisk(riskInput);
  // A punchy style shakes the picture on each impact sound, as an editor would on a punchline.
  const impacts = look?.audio.sfx === 'PUNCHY' ? (sfxCues ?? []).filter((cue) => cue.preset === 'BOOM').map((cue) => cue.atSec) : [];
  const videoFilter = look
    // The shake goes before the zoom: zoompan numbers its frames from zero, so only before it is `t` the clip's time.
    ? [colorFilter(look.color), impactShakeFilter(impacts, frame), wordCardBlurFilter(wordCards, cardsLook),
      look.motion.monoPunchIns ? monoPunchFilter(zoomShots.length ? punchShotRanges(zoomShots) : punchIns) : null,
      zoomShots.length ? zoomShotsFilter(zoomShots, frame) : punchInFilter(punchIns, look.motion.punchInZoomPct, frame),
      scene.canvas ? canvasPictureFilter(look.captions) : null]
      .filter(Boolean).join(',') || null
    : null;
  // The grade's LUT file sits next to the captions file; FFmpeg runs in this folder.
  if (look?.color.lut) await writeFile(join(directory, LUT_FILE_NAME), buildLutCube(look.color.lut, look.color.lutStrength ?? 100));
  const render: RenderVerticalClipOptions = {
    sourceVideoPath: source,
    outputMp4Path: output,
    segments: sourceSegments(timeline, segment.startSec),
    cues: plainCues,
    assScript: dressCaptions(captionUpdate?.assScript ?? (look ? captionsFor(plainCues) : place(clip.assScript)), look,
      { wordCards, canvas: scene.canvas ?? false, title: displayTitle, keywords }),
    layout: (cropBox || fillFrame ? 'CENTER_CROP_9_16' : clip.layout) as LayoutMode,
    frame,
    captionStyle: clip.captionStyle as CaptionStyleId,
    enableSfx: look ? clip.enableSfx && look.audio.sfx !== 'OFF' : clip.enableSfx,
    ...(sfxCues ? { sfxCues } : {}),
    facecamCrop,
    ...(wideScale > 1 ? { wideScale, wideFocusX: wideFocus } : {}),
    ...((clip.automationSourceKey && !fillFrame) || (twoSpeaker && !split) || manual ? { speakerShots } : {}),
    ...(split ? { speakerFaces } : {}),
    videoFilter,
    voiceFilter: look ? voiceFilter(look.audio) : null,
    crop: cropBox ?? steadyCrop,
    transition: blendSec > 0 ? { xfade: XFADE_NAMES[transitionKind as Exclude<typeof transitionKind, 'CUT'>], durationSec: blendSec } : null,
    music: library.music,
    pulseScore: look?.audio.pulseScore && !look.audio.musicTrackId
      ? { volumeDb: look.audio.musicVolumeDb ?? -18, duck: look.audio.duckMusic ?? true } : undefined,
    sfxSamples: library.sfxSamples,
    brolls,
    overlayAssFile: templateFile,
    overlayBelowCaptions: !!look?.templates?.studio && !overrides.texts?.length,
    stickers,
    progressBar: look?.templates?.progressBar
      ? { position: look.templates.progressBar, color: look.captions.highlightColor, durationSec: finalDuration } : null,
    ...(overrides.still && stillAt !== null ? { still: { atSec: stillAt, file: overrides.still.file } } : {}),
  };
  // Depth words: the strongest words stand behind the speaker. Only over a picture one person fills, and never at the
  // same time as something else on screen. A failure leaves the clip as it is.
  const depth = look?.motion.depthWords;
  const maskModel = depthWordsModel();
  if (depth && maskModel && timeline.finishedCues && !overrides.still && !split && !facecamCrop && !scene.canvas
    && clip.contentType !== 'GAMEPLAY' && frame.width === 1080 && frame.height === 1920) {
    const closeUpRanges = render.speakerShots ? soloShots(speakerShots).map((shot) => ({ startSec: shot.start, endSec: shot.end })) : [];
    const moments = chooseDepthWords(timeline.finishedCues, finalDuration, {
      // One spare: each try costs a short render, and production has four cores.
      keywords, peak, limit: depth.limit + 1,
      cuts: [...(cut ? joins : []), ...zoomShots.map((shot) => shot.startSec), ...punchIns.flatMap((p) => [p.startSec, p.endSec]),
        ...closeUpRanges.flatMap((range) => [range.startSec, range.endSec])].filter((at) => at > 0),
      avoid: [...cutaways, ...[...statCards, ...stickers, ...wordCards].map((s) => ({ startSec: s.atSec, endSec: s.atSec + s.durationSec })),
        ...sequence, ...panels.map((p) => ({ startSec: p.atSec, endSec: p.atSec + p.durationSec })),
        ...(look.templates?.hookTitle || look.templates?.studio ? [{ startSec: 0, endSec: 4.5 }] : []),
        // Studio looks put a graphic over the peak line.
        ...(look.templates?.studio ? timeline.beats.filter((beat) => beat.kind === 'PEAK') : []),
        ...(look.templates?.endCard || look.templates?.studio ? [{ startSec: finalDuration - 3, endSec: finalDuration }] : [])],
      // Between close-ups a letterboxed clip is a strip between blurred bands: no room to stand a word in.
      within: letterboxed ? closeUpRanges : null,
    });
    try {
      const { pictures, reasons } = await depthPictures(directory, moments, {
        look: depth.look, limit: depth.limit, color: look.captions.highlightColor, face: depth.font ?? 'Anton', scriptFont: look.captions.font, model: maskModel,
        // Clear of the captions, wherever the style has them.
        ...{ TOP: { top: 0.24, bottom: 0.64 }, MIDDLE: { top: 0.075, bottom: 0.5 }, BOTTOM: { top: 0.075, bottom: 0.52 } }[look.captions.position],
        plate: (plate) => renderVerticalShortWithSfx({ ...render, plate }),
      });
      if (pictures.length) {
        render.pictures = pictures;
        // A soft hit as each word lands.
        if (render.enableSfx && render.sfxCues) {
          render.sfxCues = [...render.sfxCues, ...pictures.filter((p) => !render.sfxCues!.some((cue) => Math.abs(cue.atSec - p.atSec) < 0.4))
            .map((p) => ({ preset: 'BOOM' as const, atSec: Number(p.atSec.toFixed(3)), gainDb: -14 }))];
        }
        notes.push(`Placed ${pictures.map((p) => p.word).join(', ')} behind the speaker.`);
      } else {
        notes.push('No word fitted behind the speaker in this clip.');
        if (reasons.length) console.info(`[depth-words] clip=${clip.id} none: ${reasons.join('; ')}`);
      }
    } catch (error) {
      warnOnce('Depth words', error);
      notes.push('Could not place words behind the speaker. Kept the clip as it is.');
    }
    step('depth');
  }
  try {
    await renderVerticalShortWithSfx(render);
  } catch (error) {
    if (!missingSec) throw error;
    // The recording's picture ran out, not the edit: say so and fetch it again later, with the same layout.
    stage.message = SECTION_DOWNLOAD_FAILURE;
    throw new Error(`The downloaded section ends ${missingSec.toFixed(1)} s before the clip does`, { cause: error });
  }
  if (overrides.still) {
    step('render');
    return { style, objectKey: '', thumbnailKey: null, captionUpdate, qualityIssue, durationSec: finalDuration, footageLogos: null, notes, editReview, retentionRisk, ...(styleFormat ? { format: styleFormat } : {}) };
  }

  step('render');
  stage.message = 'Rendered media failed playback checks. Review the source and retry.';
  const probe = await promisify(execFile)('ffprobe', ['-v', 'error', '-show_entries',
    'stream=codec_type,width,height:format=duration', '-of', 'json', output], { timeout: cpuStepMs(15_000) });
  const metadata = JSON.parse(probe.stdout) as { streams: { codec_type: string; width?: number; height?: number }[]; format: { duration: string } };
  const outputDuration = Number(metadata.format.duration);
  if (!Number.isFinite(outputDuration) || Math.abs(outputDuration - finalDuration) > 0.25 ||
    !metadata.streams.some(stream => stream.codec_type === 'video' && stream.width === frame.width && stream.height === frame.height) ||
    !metadata.streams.some(stream => stream.codec_type === 'audio')) throw new Error('Invalid rendered streams or duration');
  await promisify(execFile)('ffmpeg', ['-v', 'error', '-xerror', '-i', output, '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-'], { timeout: cpuStepMs(120_000) });

  step('checks');
  // With a music bed, how far it sits under the voice: the render metered both as mixed (MIX_LEVEL_FILES).
  if (library.music || (look?.audio.pulseScore && !look.audio.musicTrackId)) {
    const level = async (file: string) => parseLoudnessLog(await readFile(join(directory, file), 'utf8').catch(() => ''));
    const musicLevel = reviewMusicLevel({ voiceLufs: await level(MIX_LEVEL_FILES.voice), musicLufs: await level(MIX_LEVEL_FILES.music) });
    if (musicLevel) editReview.push(musicLevel);
  }
  // Finished-clip QA (CLIP_QA_ENABLED=true; docs/HIGHLIGHT_DISCOVERY_PLAN.md, D7): black frames, silence,
  // loudness, clipping and caption accuracy. Any issue sends the clip to review with the reason, never to a feed.
  if (clipQaEnabled()) {
    let retrim: { leadSec: number; tailSec: number } | null = null;
    try {
      const qa = await runClipQa(output, {
        durationSec: outputDuration, referenceText: clip.transcript,
        ...(captionUpdate?.transcript ? { captionText: captionUpdate.transcript } : {}),
      });
      // Auto-fix: dead edges of an automatic, unedited clip with no pause cuts (output time is recording time)
      // are trimmed and the clip renders again, once. Anything else goes to review with the reason.
      const trimmable = Boolean(clip.automationSourceKey) && clip.currentVersion === 1 && Math.abs(outputDuration - clip.durationSec) < 0.3
        && !(JSON.parse(clip.executionLogsJson) as string[]).includes(AUTO_TRIM_LOG);
      retrim = trimmable ? deadEdges(qa.measurements) : null;
      const issue = qa.issues.find((i) => i.severity === 'FIX') ?? qa.issues[0];
      if (issue && !retrim) qualityIssue ??= issue.message;
      // The same measurements, kept as checks on the clip page: loudness, black or frozen picture, and where the
      // drawn captions sit against the Shorts player's own title and top bar. Advisory, like the plan checks.
      let captionBoxes: Awaited<ReturnType<typeof measureCaptionBoxes>> | null = null;
      try {
        const captionFiles = ['output.ass', ...(templateFile ? [templateFile] : [])];
        captionBoxes = await measureCaptionBoxes(captionFiles, { cwd: directory, frame, durationSec: outputDuration });
      } catch (error) {
        warnOnce('Caption placement check', error);
      }
      editReview.push(...reviewFinishedRender({
        durationSec: outputDuration, frame, loudness: qa.measurements.loudness, black: qa.measurements.black,
        ...(qa.measurements.freeze ? { freeze: qa.measurements.freeze } : {}),
        captionBoxes, captionSampleSec: CAPTION_SAMPLE_SEC,
      }));
      retentionRisk = mapRetentionRisk({
        ...riskInput, silence: qa.measurements.silence,
        deadPicture: [...qa.measurements.black, ...(qa.measurements.freeze ?? [])],
      });
      step('qa');
    } catch (error) {
      warnOnce('Clip QA', error);
      // A check that could not run is not a pass: a person looks at the clip before it can post.
      qualityIssue ??= 'The automatic quality check could not run on this clip. Watch it before approving.';
    }
    if (retrim) throw new DeadEdgesError(retrim.leadSec, retrim.tailSec);
  }
  stage.message = 'Could not store the rendered MP4.';
  const outputBytes = (await stat(output)).size;
  if (outputBytes > MAX_SOURCE_BYTES) throw new Error('Rendered video is too large');
  // A plan with a monthly number of HD clips gets a standard-quality file with our mark next to it (services/hd-clips.ts).
  const paired = (await planOf(prisma, clip.workspaceId)).hdClips !== null;
  const objectKey = buildTenantClipObjectKey(clip.workspaceId, clip.id, `${randomUUID()}${paired ? '.hd' : ''}.mp4`);
  if (paired) {
    await writeFile(join(directory, 'watermark.png'), WATERMARK_PNG);
    await promisify(execFile)('ffmpeg', standardFileArgs('output.mp4', 'watermark.png', 'standard.mp4'),
      { cwd: directory, timeout: cpuStepMs(180_000), maxBuffer: 256 * 1024 });
    await putFile(storage, standardKeyOf(objectKey)!, join(directory, 'standard.mp4'), 'video/mp4');
  }
  await putFile(storage, objectKey, output, 'video/mp4');
  const thumbnailKey = await storeThumbnail(clip, storage, directory, thumbnailSeekSec(beats, outputDuration));
  step('upload');
  recordStages('render', timings);
  console.info(JSON.stringify({
    level: 'info', event: 'RENDER_STEPS', clipId: clip.id, durationSec: clip.durationSec, ms: timings, sectionCache, reused,
    sfx: (sfxCues ?? []).map((cue) => `${cue.preset}@${cue.atSec}`),
  }));
  let footageLogos: SeenLogo[] | null = null;
  try {
    footageLogos = await checkFootageLogos(prisma, clip.workspaceId, directory, output, finalDuration);
  } catch (error) {
    warnOnce('Logo check', error);
  }
  if (brolls.length) notes.push(`Added ${brolls.length} cutaway shot${brolls.length === 1 ? '' : 's'} (${[...new Set(brolls.map((b) => b.source === 'STOCK' ? 'stock footage from Pexels' : b.source === 'COLLECTION' ? 'credited footage' : b.source === 'MOTION' ? 'animated transcript' : b.source === 'EPISODE' ? 'this recording' : 'your library'))].join(' and ')}).`);
  if (cut && (parts.length > 1 || timeline.trimmedSec || overrides.cuts?.length || parts[0]!.startSec > 0.001 || parts[0]!.endSec < clip.durationSec - 0.001)) {
    // What was removed from the clip proper (a cold open adds its repeat in front).
    const seconds = Math.round((clip.durationSec - (finalDuration - timeline.bodyOffsetSec)) * 10) / 10;
    notes.push(overrides.cuts?.length
      ? `Removed ${look?.motion.removePauses ? 'pauses and the parts cut in the editor' : 'the parts cut in the editor'} (${seconds} s).`
      : parts.length > 1 ? `Removed ${parts.length - 1} pause${parts.length === 2 ? '' : 's'} (${seconds} s).` : `Trimmed ${seconds} s.`);
  }
  const resolved: VersionTiming = {
    speech: sourceCues, sound: soundParts, transitionSec: timeline.segments.length > 1 ? blendSec : transitionSec, parts, cutaways, plan: buildEditPlan(parts, beats, timeline.coldOpen),
    ...(timeline.coldOpen ? { coldOpen: timeline.coldOpen } : {}),
  };
  return { style, objectKey, thumbnailKey, captionUpdate, qualityIssue, durationSec: finalDuration, footageLogos, notes, editReview, retentionRisk, timing: resolved, ...(styleFormat ? { format: styleFormat } : {}) };
}

/** A still frame for the clip grid, next to the MP4. Optional: a failure only means no thumbnail. */
async function storeThumbnail(clip: ClipJob, storage: S3StorageConfig, directory: string, seekSec: number) {
  try {
    // The most typical of about two seconds of frames at the clip's peak line (thumbnailSeekSec): the first second of
    // a stream cut is often the same menu or title card, which made every clip in a grid look alike.
    await promisify(execFile)('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-ss', Math.max(0, seekSec).toFixed(2),
      '-i', 'output.mp4', '-vf', 'thumbnail=60', '-frames:v', '1', '-q:v', '3', 'thumbnail.jpg'], { cwd: directory, timeout: cpuStepMs(30_000), maxBuffer: 256 * 1024 });
    const image = await readFile(join(directory, 'thumbnail.jpg'));
    const key = buildTenantClipObjectKey(clip.workspaceId, clip.id, `${randomUUID()}.jpg`);
    return await putBytes(storage, key, image, 'image/jpeg') ? key : null;
  } catch (error) {
    warnOnce('Thumbnail', error);
    return null;
  }
}

/** Renders running in this process, each with how to hand it back (as source-automation.ts does for analyses). */
const runningRenders = new Map<string, () => Promise<unknown>>();

/**
 * Hands every render still running here back to the queue with the try it had used given back. For a worker about to
 * exit: a deploy that cuts off a long render is not a failed try, and three of them failed a healthy clip for good. A
 * render that ends after this no longer matches its claim, so its own writes change nothing.
 */
export async function releaseRunningRenders() {
  const releases = [...runningRenders.values()];
  runningRenders.clear();
  const results = await Promise.allSettled(releases.map((release) => release()));
  return results.filter((result) => result.status === 'fulfilled').length;
}

export async function renderStoredClip(prisma: PrismaClient, clip: ClipJob, storage: S3StorageConfig) {
  const startedAt = new Date();
  const staleBefore = new Date(startedAt.getTime() - RENDER_LEASE_MS);
  const claim = await prisma.clipJob.updateMany({
    where: {
      id: clip.id,
      OR: [
        // A cancelled clip is made only when someone retries it as cancelled: a worker that read it while it was
        // still queued must not start it after it was stopped.
        { executionStatus: { in: ['PENDING', 'QUEUED', 'FAILED', 'TIMED_OUT', ...(clip.executionStatus === 'CANCELLED' ? ['CANCELLED'] : [])] } },
        { executionStatus: 'RUNNING', renderLeaseAt: { lt: staleBefore }, renderAttempts: { lt: MAX_RENDER_ATTEMPTS } },
        { executionStatus: 'COMPLETED', outputMp4Path: null },
      ],
    },
    data: { executionStatus: 'RUNNING', errorMessage: null, renderLeaseAt: startedAt, renderAttempts: { increment: 1 } },
  });
  if (!claim.count) return null;
  // The lease is the clip's renderLeaseAt (not updatedAt: titles, campaigns and other edits write the clip
  // mid-render). Renewing it keeps other workers off a long render; every write that ends the render compares
  // against the latest renewal, so a worker that lost the lease writes nothing.
  let lease = startedAt;
  let renewal: Promise<void> = Promise.resolve();
  const heartbeat = setInterval(() => {
    renewal = renewal.then(async () => {
      const next = new Date();
      const kept = await prisma.clipJob.updateMany({
        where: { id: clip.id, executionStatus: 'RUNNING', renderLeaseAt: lease }, data: { renderLeaseAt: next },
      });
      if (kept.count) lease = next;
    }).catch((error: unknown) => {
      console.warn('Render lease renewal failed', clip.id, error instanceof Error ? error.message : 'UnknownError');
    });
  }, RENDER_HEARTBEAT_MS);
  const stopHeartbeat = async () => {
    clearInterval(heartbeat);
    await renewal;
  };
  runningRenders.set(clip.id, async () => {
    await stopHeartbeat();
    await prisma.clipJob.updateMany({
      where: { id: clip.id, executionStatus: 'RUNNING', renderLeaseAt: lease },
      data: { executionStatus: 'QUEUED', renderLeaseAt: null, renderAttempts: { decrement: 1 } },
    });
  });
  let directory: string | undefined;
  const stage: RenderStage = { message: DEFAULT_RENDER_FAILURE };
  try {
    directory = await mkdtemp(join(tmpdir(), 'clip-network-'));
    const media = await produceClipMedia(prisma, clip, storage, directory, stage, { styleShape: true });
    const { objectKey, thumbnailKey, captionUpdate, qualityIssue } = media;
    await stopHeartbeat();
    const compliancePassed = clip.compliancePassed;
    const approvalStatus = !compliancePassed ? 'DISQUALIFIED' : qualityIssue ? 'NEEDS_REVIEW' : 'AWAITING_APPROVAL';
    await prisma.$transaction(async (tx) => {
      // "Clip & post" approves a clip before it is made. That approval is kept (approvedAt) until the campaign check
      // right after this render, which approves the clip when it passes (evaluateClipCampaigns). A clip with a
      // quality issue, or one that was finished before, needs a person to look at it.
      const before = await tx.clipJob.findUnique({ where: { id: clip.id }, select: { approvalStatus: true, completedAt: true } });
      const keepApproval = before?.approvalStatus === 'APPROVED' && !before.completedAt && compliancePassed && !qualityIssue;
      const completed = await tx.clipJob.updateMany({
        where: { id: clip.id, executionStatus: 'RUNNING', renderLeaseAt: lease },
        data: {
          executionStatus: 'COMPLETED', outputMp4Path: objectKey, thumbnailKey, durationMs: Date.now() - startedAt.getTime(), completedAt: new Date(),
          // The style is kept with the clip, so later changes to the style or the defaults never alter it.
          editingStyleId: media.style.id, styleJson: media.style.spec ? JSON.stringify(media.style.spec) : null,
          ...captionUpdate,
          // The campaign engine checks the clip again once it is ready.
          campaignEvaluatedAt: null,
          durationSec: media.durationSec,
          // The grid and players take the video's shape from the clip.
          ...(media.format ? { outputFormat: media.format } : {}),
          detectedLogosJson: media.footageLogos ? JSON.stringify(media.footageLogos) : null,
          logosCheckedAt: media.footageLogos ? new Date() : null,
          editReviewJson: media.editReview ? JSON.stringify(media.editReview) : null,
          retentionRiskJson: media.retentionRisk ? JSON.stringify(media.retentionRisk) : null,
          approvalStatus, ...(keepApproval ? {} : { approvedAt: null }), qualityIssue: qualityIssue ?? null,
          executionLogsJson: JSON.stringify([
            ...(JSON.parse(clip.executionLogsJson) as string[]),
            ...(captionUpdate ? ['Generated subtitles from rendered audio'] : []),
            ...(clip.framingMode === 'WIDE' ? ['Rendered with wide framing after an earlier attempt failed'] : []),
            ...(qualityIssue ? [`Sent to review: ${qualityIssue}`] : []),
            ...media.notes,
            'Rendered MP4 and stored media',
          ]),
        },
      });
      if (!completed.count) {
        // Another worker took the lease over (this one stalled past RENDER_LEASE_MS); its render wins.
        console.warn('Render finished after losing its lease; result discarded', clip.id);
      }
      if (completed.count) {
        // Posts of a clip that now needs a person wait for that person, like the posts of any clip in review.
        if (!keepApproval) await holdScheduledPosts(tx, clip.id);
        // The campaign engine decides whether the clip meets its campaigns before anything posts it.
        await emitEngineEvent(tx, { workspaceId: clip.workspaceId, type: 'clip.ready', subjectId: clip.id });
        if (clip.sourceVideoId) {
          await tx.channelVideo.updateMany({ where: { id: clip.sourceVideoId, firstClipReadyAt: null }, data: { firstClipReadyAt: new Date() } });
          // A clip picked without usable speech carries its recording's title; the words just transcribed name it.
          if (captionUpdate?.transcript) await retitleFromSpeech(tx, clip, captionUpdate.transcript);
        }
        await refreshSourceStatus(tx, clip, 'CLIPPED');
        // A retried render of an edited clip refreshes that version's media too.
        if (clip.currentVersion === 1 && media.timing && (media.timing.speech || media.timing.sound || media.timing.cutaways.length)) {
          const rendered = await tx.clipJob.findUniqueOrThrow({ where: { id: clip.id } });
          await ensureOriginalVersion(tx, rendered, media.timing, await editQualitySnapshot(tx, rendered, media));
        } else {
          await tx.clipVersion.updateMany({
            where: { clipId: clip.id, version: clip.currentVersion },
            data: { renderStatus: 'COMPLETED', outputKey: objectKey, thumbnailKey, errorMessage: null, durationSec: media.durationSec },
          });
        }
        if (compliancePassed && !qualityIssue) {
          await tx.publishPost.updateMany({
            where: { clipJobId: clip.id, status: 'BLOCKED' },
            data: { status: 'AWAITING_APPROVAL', errorMessage: null },
          });
        }
      }
    });
  } catch (error) {
    await stopHeartbeat();
    if (error instanceof DeadEdgesError) {
      // Cut the dead edges from the clip itself and render it again (the next render re-transcribes its captions).
      const startSec = clip.startSec + error.leadSec;
      const endSec = clip.endSec - error.tailSec;
      const durationSec = endSec - startSec;
      await prisma.clipJob.updateMany({
        where: { id: clip.id, executionStatus: 'RUNNING', renderLeaseAt: lease },
        data: {
          executionStatus: 'QUEUED', startSec, endSec, durationSec,
          sfxCuesJson: shiftClipTimings(clip.sfxCuesJson, error.leadSec, durationSec),
          speakerTurnsJson: shiftClipTimings(clip.speakerTurnsJson, error.leadSec, durationSec),
          executionLogsJson: JSON.stringify([...(JSON.parse(clip.executionLogsJson) as string[]), AUTO_TRIM_LOG]),
        },
      });
      return prisma.clipJob.findUniqueOrThrow({ where: { id: clip.id } });
    }
    if (error instanceof ReplayPendingError && Date.now() - clip.createdAt.getTime() < REPLAY_WAIT_LIMIT_MS) {
      // Left RUNNING with a lease that runs out in REPLAY_WAIT_MS, and the claim given back: the stale-lease path
      // claims it again then, and nothing else picks it up meanwhile.
      const logs = JSON.parse(clip.executionLogsJson) as string[];
      await prisma.clipJob.updateMany({
        where: { id: clip.id, executionStatus: 'RUNNING', renderLeaseAt: lease },
        data: {
          renderLeaseAt: new Date(Date.now() + REPLAY_WAIT_MS - RENDER_LEASE_MS), renderAttempts: { decrement: 1 },
          ...(logs.at(-1) === REPLAY_WAIT_LOG ? {} : { executionLogsJson: JSON.stringify([...logs, REPLAY_WAIT_LOG]) }),
        },
      });
      return prisma.clipJob.findUniqueOrThrow({ where: { id: clip.id } });
    }
    console.error('Clip rendering failed', clip.id, error);
    // Retry an automatic clip once with wide framing before asking a person to review it. Not when the section
    // could not be downloaded: wide framing cannot help, and it would drop the creator's layout for nothing.
    // Nor when the worker itself ran out of memory, space or time: the layout is not to blame.
    const downloading = stage.message === SECTION_DOWNLOAD_FAILURE || stage.message === ORIGINAL_REMOVED_MESSAGE;
    const automatic = Boolean(clip.automationSourceKey);
    const retryWide = automatic && clip.framingMode !== 'WIDE' && !downloading && !isOutOfResources(error) && !isTimedOut(error);
    const message = (downloading && downloadFailureMessage(error)) || stage.message;
    const reason = `${message} (${failureSummary(error)})`;
    const { renderAttempts } = await prisma.clipJob.findUniqueOrThrow({ where: { id: clip.id }, select: { renderAttempts: true } });
    if (!retryWide && automatic && renderAttempts < MAX_RENDER_ATTEMPTS
      && (downloading ? isTemporaryDownloadFailure(error) : isTemporaryRenderFailure(error))) {
      // Left RUNNING with a lease that runs out after the wait, as for a pending replay: the stale-lease path claims
      // it again then. The claim stays used, so a clip that keeps failing still ends after MAX_RENDER_ATTEMPTS.
      const waitMs = renderRetryWaitMs(renderAttempts);
      await prisma.clipJob.updateMany({
        where: { id: clip.id, executionStatus: 'RUNNING', renderLeaseAt: lease },
        data: {
          renderLeaseAt: new Date(Date.now() + waitMs - RENDER_LEASE_MS),
          executionLogsJson: JSON.stringify([...(JSON.parse(clip.executionLogsJson) as string[]),
            `Attempt ${renderAttempts} failed: ${reason}. Trying again in ${Math.round(waitMs / 60_000)} minutes.`]),
        },
      });
      return prisma.clipJob.findUniqueOrThrow({ where: { id: clip.id } });
    }
    // Every failure's reason stays in the clip's log: the wide render that follows clears the quality issue.
    const executionLogsJson = JSON.stringify([...(JSON.parse(clip.executionLogsJson) as string[]),
      `${retryWide ? 'First attempt failed' : 'Rendering failed'}: ${reason}`]);
    await prisma.$transaction(async (tx) => {
      const failed = await tx.clipJob.updateMany({
        where: { id: clip.id, executionStatus: 'RUNNING', renderLeaseAt: lease },
        data: retryWide
          ? {
            executionStatus: 'QUEUED', framingMode: 'WIDE', errorMessage: null, qualityIssue: stage.message, executionLogsJson,
          }
          : { executionStatus: 'FAILED', errorMessage: message, qualityIssue: message, executionLogsJson },
      });
      if (failed.count && !retryWide) {
        // A clip that never produced media gives its monthly clip back.
        await refundClipQuota(tx, clip);
        await refreshSourceStatus(tx, clip, 'FAILED');
      }
    });
  } finally {
    runningRenders.delete(clip.id);
    clearInterval(heartbeat);
    if (directory) await rm(directory, { recursive: true, force: true });
  }
  return prisma.clipJob.findUniqueOrThrow({ where: { id: clip.id } });
}

/**
 * Renders whose lease ran out and that nothing will pick up again end as FAILED (refunding the monthly clip)
 * so a person can review or retry them:
 * - after MAX_RENDER_ATTEMPTS claims: the process keeps dying on them;
 * - manual clips (no automation source) at any attempt: the API renders those on a retry, and the worker pool
 *   never claims them, so an API restart mid-render would otherwise leave them RUNNING for good.
 */
export async function failExhaustedRenders(prisma: PrismaClient, workspaceId: string) {
  const exhausted = await prisma.clipJob.findMany({
    where: {
      workspaceId, executionStatus: 'RUNNING',
      OR: [{ renderAttempts: { gte: MAX_RENDER_ATTEMPTS } }, { automationSourceKey: null }],
      renderLeaseAt: { lt: new Date(Date.now() - RENDER_LEASE_MS) },
    },
    take: 20,
  });
  let failed = 0;
  for (const clip of exhausted) {
    const message = clip.renderAttempts >= MAX_RENDER_ATTEMPTS ? EXHAUSTED_MESSAGE : ABANDONED_MESSAGE;
    await prisma.$transaction(async (tx) => {
      const ended = await tx.clipJob.updateMany({
        where: { id: clip.id, executionStatus: 'RUNNING', renderLeaseAt: clip.renderLeaseAt },
        data: { executionStatus: 'FAILED', errorMessage: message, qualityIssue: message },
      });
      if (!ended.count) return;
      failed++;
      await refundClipQuota(tx, clip);
      await refreshSourceStatus(tx, clip, 'FAILED');
    });
  }
  return failed;
}
