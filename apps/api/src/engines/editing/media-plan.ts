import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ClipJob, PrismaClient } from '@prisma/client';
import {
  adaptiveSilenceDb, chooseBrollMoments, LEVEL_WINDOW_SEC, parseRmsLevels, parseSilences, planJumpCuts, silencesFromLevels,
  planContextPanels, type ContextPanel, type BrollMoment, type TimedSpeechCue, type TimeRange,
  cpuStepMs,
} from '@clip-network/clip-engine';
import type { EditingStyleSpec, SfxPresetId } from '@clip-network/shared';
import { detectLogos, getLogoVisionConfig, type SeenLogo } from '../../integrations/logo-vision.js';
import { downloadStockClip, findStockClip, isStockFootageConfigured } from '../../integrations/stock-footage.js';
import type { S3StorageConfig } from '../../integrations/storage.js';

/**
 * The parts of an edit that need more than the source video: pauses to cut, the workspace's music and
 * recorded effects, cutaway footage and the logo check. Each one degrades to "left out" on failure, so a
 * missing file or an unreachable provider never fails the render; the caller logs what was skipped.
 */

const run = promisify(execFile);
type Download = (storage: S3StorageConfig, key: string, target: string, budget: number) => Promise<number>;

const MUSIC_BUDGET = 40 * 1024 * 1024;
const SFX_BUDGET = 5 * 1024 * 1024;
const BROLL_BUDGET = 150 * 1024 * 1024;

const ext = (key: string) => (/\.(mp3|m4a|aac|wav|mp4|mov)$/i.exec(key)?.[1] ?? 'bin').toLowerCase();

/** Fixed silence threshold, and the shortest pause worth cutting. */
const FIXED_SILENCE_DB = -35;
const MIN_PAUSE_SEC = 0.5;

/** Whether pauses are measured against the clip's own noise floor (ADAPTIVE_SILENCE=on) instead of a fixed -35 dB. */
export function adaptiveSilenceEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env['ADAPTIVE_SILENCE']?.trim().toLowerCase() === 'on';
}

/**
 * Pauses in the clip's audio (at least 0.5 s), as the parts to keep. Quieter than -35 dB counts as a pause; with
 * ADAPTIVE_SILENCE=on the threshold comes from the clip's own floor and speech level (silence-threshold.ts), so
 * pauses under game audio or music are found too; when the two cannot be told apart (or no levels came back) the
 * fixed -35 dB silencedetect runs as without the switch.
 */
export async function planPauseCuts(directory: string, segment: TimeRange, durationSec: number, transitionSec: number): Promise<TimeRange[]> {
  if (adaptiveSilenceEnabled()) {
    const { stderr } = await run('ffmpeg', ['-hide_banner', '-nostats', '-protocol_whitelist', 'file', '-i', 'source.mp4', '-vn',
      '-af', `aresample=async=1:first_pts=0,atrim=start=${segment.startSec}:end=${segment.endSec},asetpts=PTS-STARTPTS,aresample=48000,` +
        `asetnsamples=n=${Math.round(48000 * LEVEL_WINDOW_SEC)},astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level`,
      '-f', 'null', '-'], { cwd: directory, timeout: cpuStepMs(120_000), maxBuffer: 16 * 1024 * 1024 });
    const levels = parseRmsLevels(stderr);
    const thresholdDb = adaptiveSilenceDb(levels);
    if (thresholdDb !== null) {
      return planJumpCuts(silencesFromLevels(levels, thresholdDb, MIN_PAUSE_SEC, LEVEL_WINDOW_SEC, durationSec), durationSec, transitionSec);
    }
  }
  const { stderr } = await run('ffmpeg', ['-hide_banner', '-nostats', '-protocol_whitelist', 'file', '-i', 'source.mp4', '-vn',
    '-af', `aresample=async=1:first_pts=0,atrim=start=${segment.startSec}:end=${segment.endSec},asetpts=PTS-STARTPTS,silencedetect=noise=${FIXED_SILENCE_DB}dB:d=${MIN_PAUSE_SEC}`,
    '-f', 'null', '-'], { cwd: directory, timeout: cpuStepMs(120_000), maxBuffer: 4 * 1024 * 1024 });
  return planJumpCuts(parseSilences(stderr, durationSec), durationSec, transitionSec);
}

export interface LibraryAudio {
  music: { file: string; volumeDb: number; duck: boolean } | null;
  sfxSamples: Partial<Record<SfxPresetId, string>>;
  skipped: string[];
}

/** Downloads the style's music track and the workspace's recorded effects into the render folder. */
export async function fetchLibraryAudio(
  prisma: PrismaClient, clip: Pick<ClipJob, 'workspaceId'>, look: EditingStyleSpec, directory: string, storage: S3StorageConfig, download: Download,
): Promise<LibraryAudio> {
  const result: LibraryAudio = { music: null, sfxSamples: {}, skipped: [] };
  if (look.audio.musicTrackId) {
    const track = await prisma.mediaAsset.findFirst({ where: { id: look.audio.musicTrackId, workspaceId: clip.workspaceId, kind: 'MUSIC' } });
    if (!track) {
      result.skipped.push('music (the track was removed from the library)');
    } else {
      try {
        const file = `music.${ext(track.objectKey)}`;
        await download(storage, track.objectKey, join(directory, file), MUSIC_BUDGET);
        result.music = { file, volumeDb: look.audio.musicVolumeDb ?? -18, duck: look.audio.duckMusic ?? true };
      } catch {
        result.skipped.push('music (the file could not be downloaded)');
      }
    }
  }
  if (look.audio.sfx !== 'OFF') {
    // The newest upload for each built-in effect replaces it.
    const samples = await prisma.mediaAsset.findMany({
      where: { workspaceId: clip.workspaceId, kind: 'SFX', sfxPreset: { not: null } }, orderBy: { createdAt: 'desc' }, take: 50,
    });
    for (const sample of samples) {
      const preset = sample.sfxPreset as SfxPresetId;
      if (result.sfxSamples[preset]) continue;
      try {
        const file = `sfx-${preset.toLowerCase()}.${ext(sample.objectKey)}`;
        await download(storage, sample.objectKey, join(directory, file), SFX_BUDGET);
        result.sfxSamples[preset] = file;
      } catch {
        result.skipped.push(`the recorded ${preset.toLowerCase()} effect`);
      }
    }
  }
  return result;
}

export interface BrollInsert { file: string; atSec: number; durationSec: number; source: 'LIBRARY' | 'STOCK' | 'EPISODE' | 'MOTION' | 'COLLECTION'; panel?: ContextPanel }

/**
 * Cutaway shots for the style's B-roll count: the library's footage whose tags match what is said,
 * otherwise stock footage searched by the sentence's keywords (when Pexels is set up).
 */
export async function fetchBroll(
  prisma: PrismaClient, clip: Pick<ClipJob, 'workspaceId'>, count: number, cues: readonly TimedSpeechCue[], durationSec: number,
  directory: string, storage: S3StorageConfig, download: Download, panels = false,
): Promise<{ inserts: BrollInsert[]; skipped: string[] }> {
  const skipped: string[] = [];
  if (count <= 0) return { inserts: [], skipped };
  const library = (await prisma.mediaAsset.findMany({ where: { workspaceId: clip.workspaceId, kind: 'BROLL' }, take: 200 }))
    .filter(asset => panels || !asset.contentType.startsWith('image/'))
    .map((asset) => ({ asset, tags: JSON.parse(asset.tagsJson) as string[] }));
  if (panels) {
    const inserts: BrollInsert[] = [];
    const matches = planContextPanels(cues, library.map(({ asset, tags }) => ({
      id: asset.id, tags, still: asset.contentType.startsWith('image/'),
    })), durationSec, count);
    for (const { assetId, ...panel } of matches) {
      const asset = library.find(item => item.asset.id === assetId)!.asset;
      const ext = asset.contentType === 'image/jpeg' ? 'jpg' : panel.still ? 'png' : 'mp4';
      const file = `context${inserts.length}.${ext}`;
      try {
        await download(storage, asset.objectKey, join(directory, file), BROLL_BUDGET);
        inserts.push({ file, atSec: panel.atSec, durationSec: panel.durationSec, source: 'LIBRARY', panel });
      } catch { skipped.push('an unavailable context panel'); }
    }
    return { inserts, skipped };
  }
  const moments: BrollMoment[] = chooseBrollMoments(cues, durationSec, count, library.flatMap((item) => item.tags));
  const inserts: BrollInsert[] = [];
  const used = new Set<string>();
  for (const [index, moment] of moments.entries()) {
    const file = `broll${index}.mp4`;
    const match = library
      .filter((item) => !used.has(item.asset.id))
      .map((item) => ({ item, hits: item.tags.filter((tag) => moment.keywords.includes(tag)).length }))
      .sort((a, b) => b.hits - a.hits)[0];
    try {
      if (match && match.hits > 0) {
        await download(storage, match.item.asset.objectKey, join(directory, file), BROLL_BUDGET);
        used.add(match.item.asset.id);
        inserts.push({ file, atSec: moment.atSec, durationSec: moment.durationSec, source: 'LIBRARY' });
      } else if (isStockFootageConfigured()) {
        const stock = await findStockClip(moment.keywords.slice(0, 2).join(' '));
        if (!stock) { skipped.push(`a cutaway for "${moment.keywords[0]}" (no stock footage found)`); continue; }
        await downloadStockClip(stock.url, join(directory, file));
        inserts.push({ file, atSec: moment.atSec, durationSec: moment.durationSec, source: 'STOCK' });
      } else {
        skipped.push(`a cutaway for "${moment.keywords[0]}" (no matching footage in the library, stock footage not set up)`);
      }
    } catch {
      skipped.push(`a cutaway for "${moment.keywords[0]}" (the footage could not be downloaded)`);
    }
  }
  return { inserts, skipped };
}

/** Names of logos the workspace's active campaigns require, for the vision model to look for. */
async function requiredLogoNames(prisma: PrismaClient, workspaceId: string) {
  const rules = await prisma.campaignRule.findMany({
    where: { type: 'LOGO_REQUIRED', enabled: true, campaign: { workspaceId, status: 'ACTIVE' } }, select: { configJson: true }, take: 50,
  });
  return rules.flatMap((rule) => {
    try { const logo = (JSON.parse(rule.configJson) as { logo?: unknown }).logo; return typeof logo === 'string' ? [logo] : []; } catch { return []; }
  });
}

/**
 * A 360p proxy for frames sent to a vision model: the short side scaled to 360 px (`scale=-2:360` for a landscape
 * frame, 360 px wide for a vertical clip), aspect kept. Logos stay legible and each upload is a fraction of the bytes.
 */
export const VISION_PROXY_SCALE = "scale='if(gt(iw,ih),-2,360)':'if(gt(iw,ih),360,-2)'";

/**
 * Logos visible in six evenly spaced frames of the finished clip, when a vision model is set up.
 * Null when it is not set up or gave no usable answer (the campaign then asks a person).
 */
export async function checkFootageLogos(prisma: PrismaClient, workspaceId: string, directory: string, output: string, durationSec: number): Promise<SeenLogo[] | null> {
  const config = getLogoVisionConfig();
  if (!config) return null;
  const times = Array.from({ length: 6 }, (_, index) => Math.round(((index + 0.5) * durationSec / 6) * 100) / 100);
  const frames: { atSec: number; jpeg: Buffer }[] = [];
  for (const [index, atSec] of times.entries()) {
    const file = join(directory, `logo-frame-${index}.jpg`);
    await run('ffmpeg', ['-v', 'error', '-y', '-ss', String(atSec), '-i', output, '-frames:v', '1', '-vf', VISION_PROXY_SCALE, '-q:v', '4', file],
      { timeout: cpuStepMs(30_000) });
    frames.push({ atSec, jpeg: await readFile(file) });
  }
  return detectLogos(config, frames, await requiredLogoNames(prisma, workspaceId));
}
