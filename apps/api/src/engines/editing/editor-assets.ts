import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ClipJob } from '@prisma/client';
import { createPresignedS3Url, listObjectKeys, type S3StorageConfig } from '../../integrations/storage.js';
import { downloadSource, FRAMING_CACHE_VERSION, MAX_SOURCE_BYTES, pickCachedSection, putFile, sectionCacheFolder } from './render-clip.js';

const run = promisify(execFile);

/** Thumbnails in the editor's filmstrip: one per second, at most this many. */
const SPRITE_MAX = 120;
/** Waveform resolution: one peak per this many seconds. */
const PEAK_STEP_SEC = 0.05;

export interface EditorMedia {
  /** Where the proxy starts in the recording; the clip is [clip.startSec, clip.endSec] inside it. */
  startSec: number;
  durationSec: number;
  proxyUrl: string;
  spriteUrl: string;
  /** Thumbnails in the sprite, evenly spread over the proxy, each `thumbWidth` px wide, in one row. */
  spriteCount: number;
  thumbWidth: number;
  /** Loudness peaks (0-1), one per `peakStepSec` from `startSec`. */
  peaks: number[];
  peakStepSec: number;
}

/** Peaks (0-1) from an FFmpeg astats log with one `Peak_level` line per window: dBFS turned into a 0-1 bar. */
export function readPeaks(log: string) {
  return [...log.matchAll(/lavfi\.astats\.Overall\.Peak_level=(-?inf|-?[0-9.]+)/g)].map(([, value]) => {
    const db = /inf/.test(value!) ? -90 : Number(value);
    return Math.round(Math.max(0, Math.min(1, (db + 60) / 60)) * 1000) / 1000;
  });
}

const building = new Map<string, Promise<Omit<EditorMedia, 'proxyUrl' | 'spriteUrl'> | null>>();
/** When each section's last build failed, so a waiting editor stops asking for a while. */
const failedBuilds = new Map<string, number>();
const FAILED_BUILD_PAUSE_MS = 10 * 60_000;

/**
 * The editor's media for a clip cut from a platform recording: a small proxy of the cached section (540 px
 * high, a keyframe every half second so seeking is instant), a filmstrip sprite and a waveform. Made once
 * from the section cache and kept beside it. Null when the section was never cached (the clip was made
 * before the cache existed, or was uploaded); the editor then shows the current version instead.
 */
export async function editorMedia(storage: S3StorageConfig, browserStorage: S3StorageConfig, clip: ClipJob): Promise<EditorMedia | null> {
  return (await editorMediaState(storage, browserStorage, clip, true)).media;
}

/**
 * Like `editorMedia`, but with `wait` false it never waits for a first build: it starts the build in the
 * background and answers at once with `pending: true`, so the editor opens on the current version within a
 * moment instead of after the proxy is made (that took about 40 s on a long section).
 */
export async function editorMediaState(storage: S3StorageConfig, browserStorage: S3StorageConfig, clip: ClipJob, wait: boolean): Promise<{ media: EditorMedia | null; pending: boolean }> {
  if (!clip.sourceSectionUrl) return { media: null, pending: false };
  const folder = sectionCacheFolder(clip.sourceSectionUrl);
  const section = pickCachedSection(await listObjectKeys(storage, folder), clip.sourceOffsetSec, clip.endSec);
  if (!section) return { media: null, pending: false };
  // v2: the preview is made at the section's own resolution (up to 1080p); v1 was 540p and looked soft once cropped.
  const base = `${folder}editor/v2-${Math.round(section.fromSec * 1000)}-${Math.round(section.toSec * 1000)}/`;
  const sign = (name: string) => createPresignedS3Url({ config: browserStorage, method: 'GET', objectKey: `${base}${name}` });
  const meta = await fetch(createPresignedS3Url({ config: storage, method: 'GET', objectKey: `${base}meta.json` }), { signal: AbortSignal.timeout(10_000) });
  let saved: Omit<EditorMedia, 'proxyUrl' | 'spriteUrl'> | null = meta.ok ? await meta.json() as Omit<EditorMedia, 'proxyUrl' | 'spriteUrl'> : null;
  if (!saved) {
    // One build per section at a time; a second editor opening a clip of the same section waits for it.
    // A build that just failed is not retried by every poll: the editor keeps the current version instead.
    const failed = failedBuilds.get(base);
    if (!wait && failed && Date.now() - failed < FAILED_BUILD_PAUSE_MS) return { media: null, pending: false };
    if (!building.has(base)) {
      building.set(base, buildEditorMedia(storage, section.key, base, section.fromSec, section.toSec)
        .then((made) => { if (made) failedBuilds.delete(base); else failedBuilds.set(base, Date.now()); return made; })
        .finally(() => building.delete(base)));
    }
    if (!wait) return { media: null, pending: true };
    saved = await building.get(base)!;
  }
  return { media: saved && { ...saved, proxyUrl: sign('proxy.mp4'), spriteUrl: sign('sprite.jpg') }, pending: false };
}

async function buildEditorMedia(storage: S3StorageConfig, sectionKey: string, base: string, fromSec: number, toSec: number) {
  const directory = await mkdtemp(join(tmpdir(), 'clip-editor-'));
  try {
    await downloadSource(storage, sectionKey, join(directory, 'section.mp4'), MAX_SOURCE_BYTES);
    const ff = (args: string[]) => run('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args], { cwd: directory, timeout: 120_000, maxBuffer: 32 * 1024 * 1024 });
    // The editor crops the wide shot to 9:16, so the preview keeps the full height (at most 1080) to stay sharp.
    await ff(['-i', 'section.mp4', '-vf', 'scale=-2:min(1080\\,ih)', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
      '-g', '15', '-keyint_min', '15', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', 'proxy.mp4']);
    const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', 'proxy.mp4'], { cwd: directory, timeout: 15_000 });
    const durationSec = Math.max(0.1, Number(stdout.trim()) || toSec - fromSec);
    const spriteCount = Math.max(1, Math.min(SPRITE_MAX, Math.ceil(durationSec)));
    const thumbWidth = 96;
    await ff(['-i', 'proxy.mp4', '-vf', `fps=${(spriteCount / durationSec).toFixed(4)},scale=${thumbWidth}:-2,tile=${spriteCount}x1`, '-frames:v', '1', '-q:v', '6', 'sprite.jpg']);
    const { stderr } = await run('ffmpeg', ['-hide_banner', '-i', 'proxy.mp4', '-vn', '-af',
      `aresample=8000,asetnsamples=n=${Math.round(8000 * PEAK_STEP_SEC)},astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.Peak_level`,
      '-f', 'null', '-'], { cwd: directory, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
    const media = { startSec: fromSec, durationSec, spriteCount, thumbWidth, peaks: readPeaks(stderr), peakStepSec: PEAK_STEP_SEC };
    await putFile(storage, `${base}proxy.mp4`, join(directory, 'proxy.mp4'), 'video/mp4');
    await putFile(storage, `${base}sprite.jpg`, join(directory, 'sprite.jpg'), 'image/jpeg');
    await writeFile(join(directory, 'meta.json'), JSON.stringify(media));
    await putFile(storage, `${base}meta.json`, join(directory, 'meta.json'), 'application/json');
    return media;
  } catch (error) {
    console.warn('Editor media could not be made', error instanceof Error ? error.message : 'unknown');
    return null;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * A cached JSON result for this clip's own cut (its captions, framing or kept parts), when a render stored one.
 * `variant` narrows it to one kind of result, such as the pause plan for one transition length (`t300`);
 * `solo` reads the framing of a look that follows one speaker at a time (soloFraming), kept under its own name.
 */
export async function cachedCutJson<T>(storage: S3StorageConfig, clip: ClipJob, kind: 'captions' | 'framing' | 'pauses', variant = '', solo = false): Promise<T | null> {
  if (!clip.sourceSectionUrl) return null;
  const version = kind === 'framing' ? `${solo ? 'solo-' : ''}${FRAMING_CACHE_VERSION}` : 'v1';
  const prefix = `${sectionCacheFolder(clip.sourceSectionUrl)}${kind}/${version}-${Math.round(clip.startSec * 1000)}-${Math.round(clip.endSec * 1000)}-${variant}`;
  const key = (await listObjectKeys(storage, prefix)).sort().at(-1);
  if (!key) return null;
  const response = await fetch(createPresignedS3Url({ config: storage, method: 'GET', objectKey: key }), { signal: AbortSignal.timeout(10_000) });
  return response.ok ? await response.json() as T : null;
}
