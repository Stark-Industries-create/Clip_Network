import { execFile } from 'node:child_process';
import { hostname, tmpdir } from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { PrismaClient } from '@prisma/client';
import { cpuStepMs, type TimedSpeechCue } from '@clip-network/clip-engine';
import { createPresignedS3Url, type S3StorageConfig } from '../../integrations/storage.js';
import { runPool } from '../../services/run-pool.js';
import { downloadHlsSection, downloadMp4Section, isHlsMediaUrl, isYouTubeMediaUrl } from './fast-section.js';
import { transcribeSpeech, whisperProcessPlan } from './speech-timing.js';

/**
 * One recording's transcription shared by every idle worker.
 *
 * Transcribing is most of an analysis (751 of 878 s for a 7.9-hour Twitch replay on one 8-vCPU worker), and its
 * windows are independent. The worker running the analysis (the leader) writes a scan plan to storage and one
 * `ScanWindow` row per window still to do, best ranked first. Every participant claims windows with an atomic
 * compare-and-set and a lease, and stores each result where the analysis already keeps them (`windows/<n>.json`).
 * A helper fetches only its window's audio from the platform (the HLS segments or MP4 fragments that cover it, in
 * parallel), so nothing large is uploaded. The leader takes over any window whose lease runs out and reads the
 * helpers' results when every window is done. With no helper the leader does all windows, as before.
 *
 * Wall time with N workers is about the steps that run once (download, decode, signals, speaker labels, ranking:
 * 127 s on that replay) plus transcription / N.
 */

const run = promisify(execFile);

/** A claimed window must report progress within this long, or another participant takes it over. */
export const WINDOW_LEASE_MS = 3 * 60_000;
const WINDOW_HEARTBEAT_MS = 30_000;
/** Windows one helper task takes per whisper process before it hands the slot back to the scheduler. */
const HELPER_WINDOWS_PER_LANE = 3;

/** Where helpers fetch a window's audio: the platform media the leader downloaded the whole audio from. */
export type ScanMedia = { kind: 'hls' | 'mp4'; url: string; offsetSec: number };

export interface ScanPlan {
  windowSec: number;
  durationSec: number;
  language: string;
  media: ScanMedia;
  silences: { startSec: number; endSec: number }[];
}

/** Media a helper can cut a window from, or null (then only the leader transcribes). Pure. */
export function shareableMedia(input: { mp4Url?: string | null | undefined; hlsUrl?: string | null | undefined }, offsetSec = 0): ScanMedia | null {
  if (input.hlsUrl && isHlsMediaUrl(input.hlsUrl)) return { kind: 'hls', url: input.hlsUrl, offsetSec };
  // YouTube's small M4A formats are fragmented MP4 with an index; WebM (Opus) is not, so it is not shared.
  if (input.mp4Url && isYouTubeMediaUrl(input.mp4Url)) return { kind: 'mp4', url: input.mp4Url, offsetSec };
  return null;
}

/** The silences inside one window, relative to its start. Pure. */
export function windowSilences(silences: readonly { startSec: number; endSec: number }[], start: number, length: number) {
  return silences.filter((s) => s.endSec > start && s.startSec < start + length)
    .map((s) => ({ startSec: Math.max(0, s.startSec - start), endSec: Math.min(length, s.endSec - start) }));
}

/** A window's lines in recording time, without per-word detail (as the analysis stores them). Pure. */
export function windowCues(cues: readonly TimedSpeechCue[], start: number): TimedSpeechCue[] {
  return cues.map(({ words: _words, ...cue }) => ({ ...cue, startSec: cue.startSec + start, endSec: cue.endSec + start }));
}

const claimable = (key: string | undefined, now: Date) => ({
  ...(key ? { analysisKey: key } : {}),
  OR: [{ status: 'QUEUED' }, { status: 'RUNNING', leaseUntil: { lt: now } }],
});

/** Claim the best ranked open window (of `key`, or of any recording, oldest analysis first). Atomic across processes. */
async function claimWindow(prisma: PrismaClient, key?: string) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const now = new Date();
    const open = await prisma.scanWindow.findFirst({ where: claimable(key, now), orderBy: [{ createdAt: 'asc' }, { rank: 'asc' }] });
    if (!open) return null;
    const taken = await prisma.scanWindow.updateMany({
      where: { id: open.id, ...claimable(undefined, now) },
      data: { status: 'RUNNING', leaseUntil: new Date(now.getTime() + WINDOW_LEASE_MS), owner: hostname().slice(0, 100) },
    });
    if (taken.count) return open;
  }
  return null;
}

/** Run `work` on a claimed window, renewing its lease, and mark it done (or open again if it failed). */
async function withLease(prisma: PrismaClient, id: string, work: () => Promise<void>) {
  const renew = setInterval(() => {
    void prisma.scanWindow.updateMany({ where: { id, status: 'RUNNING' }, data: { leaseUntil: new Date(Date.now() + WINDOW_LEASE_MS) } })
      .catch(() => undefined);
  }, WINDOW_HEARTBEAT_MS);
  try {
    await work();
    await prisma.scanWindow.updateMany({ where: { id }, data: { status: 'DONE', leaseUntil: null } });
  } catch (error) {
    await prisma.scanWindow.updateMany({ where: { id, status: 'RUNNING' }, data: { status: 'QUEUED', leaseUntil: null } }).catch(() => undefined);
    throw error;
  } finally {
    clearInterval(renew);
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The leader's side: share `indices` (best first) of the analysis stored under `key`, transcribe windows itself in
 * `lanes` parallel lanes, and return when every window is done. `transcribe(index)` must store the window's result;
 * `load(index)` reads a result a helper stored. Windows already done (`done`) are not shared.
 */
export async function shareScan(options: {
  prisma: PrismaClient; key: string; indices: readonly number[]; done: ReadonlySet<number>; lanes: number;
  transcribe: (index: number) => Promise<void>; load: (index: number) => Promise<void>; signal?: AbortSignal; pollMs?: number;
}) {
  const { prisma, key } = options;
  const todo = options.indices.filter((index) => !options.done.has(index));
  if (!todo.length) return;
  // Rows of an earlier, interrupted run of this analysis are stale: its finished windows are in storage.
  await prisma.scanWindow.deleteMany({ where: { analysisKey: key } });
  await prisma.scanWindow.createMany({ data: todo.map((windowIndex, rank) => ({ analysisKey: key, windowIndex, rank })) });
  const mine = new Set<number>();
  try {
    await runPool(Array.from({ length: Math.max(1, options.lanes) }), options.lanes, async () => {
      for (;;) {
        options.signal?.throwIfAborted();
        const window = await claimWindow(prisma, key);
        if (window) {
          await withLease(prisma, window.id, () => options.transcribe(window.windowIndex));
          mine.add(window.windowIndex);
          continue;
        }
        // Nothing open: done when no window is still running elsewhere; else wait (a lease may run out).
        if (!await prisma.scanWindow.count({ where: { analysisKey: key, status: { not: 'DONE' } } })) return;
        await sleep(options.pollMs ?? 2000);
      }
    });
    for (const index of todo) if (!mine.has(index)) await options.load(index);
  } finally {
    await prisma.scanWindow.deleteMany({ where: { analysisKey: key } }).catch(() => undefined);
  }
}

/**
 * Claim and work through open windows of any recording, `lanes` at a time, at most `perLane` per lane. Returns how
 * many were done. A window whose work throws goes back to the queue (and the error is thrown).
 */
export async function helpWindows(prisma: PrismaClient, lanes: number, perLane: number,
  work: (window: { analysisKey: string; windowIndex: number }) => Promise<void>) {
  let done = 0;
  await runPool(Array.from({ length: Math.max(1, lanes) }), lanes, async () => {
    for (let n = 0; n < perLane; n++) {
      const window = await claimWindow(prisma);
      if (!window) return;
      await withLease(prisma, window.id, () => work(window));
      done++;
    }
  });
  return done;
}

/** Stores and reads analysis files under a prefix in object storage. */
function objectStore(storage: S3StorageConfig, prefix: string, signal?: AbortSignal) {
  const url = (name: string, method: 'GET' | 'PUT') => createPresignedS3Url({ config: storage, method, objectKey: `${prefix}/${name}` });
  return {
    put: async (name: string, body: string) => {
      const response = await fetch(url(name, 'PUT'), { method: 'PUT', body, headers: { 'Content-Type': 'application/json' }, ...(signal ? { signal } : {}) });
      if (!response.ok) throw new Error('Could not store a scan window');
    },
    get: async <T>(name: string): Promise<T | null> => {
      const response = await fetch(url(name, 'GET'), signal ? { signal } : {});
      if (response.status === 404) return null;
      if (!response.ok) throw new Error('Could not read the scan plan');
      return await response.json() as T;
    },
  };
}

/**
 * A helper: when this worker is idle, transcribe windows of recordings other workers are analysing. Returns how many
 * windows it did (0 when there were none). Only one helper runs per process; it uses every whisper lane.
 */
export function createScanHelper(options: {
  prisma: PrismaClient; storage: S3StorageConfig; modelPath?: string | undefined;
  scanModelPath?: string | undefined; scanModelPathEn?: string | undefined;
}) {
  let running = false;
  const plans = new Map<string, ScanPlan | null>();
  return async function helpScan(): Promise<number> {
    if (running || !options.modelPath) return 0;
    if (!await options.prisma.scanWindow.count({ where: claimable(undefined, new Date()) })) return 0;
    running = true;
    try {
      const { processes, threads } = whisperProcessPlan();
      return await helpWindows(options.prisma, processes, HELPER_WINDOWS_PER_LANE, async (window) => {
        const store = objectStore(options.storage, window.analysisKey, AbortSignal.timeout(WINDOW_LEASE_MS * 2));
        if (!plans.has(window.analysisKey)) plans.set(window.analysisKey, await store.get<ScanPlan>('scan-plan.json'));
        const plan = plans.get(window.analysisKey);
        if (!plan) throw new Error('Scan plan is missing');
        const model = (plan.language === 'en' && options.scanModelPathEn) || options.scanModelPath || options.modelPath!;
        const start = window.windowIndex * plan.windowSec;
        const length = Math.min(plan.windowSec, plan.durationSec - start);
        const dir = await mkdtemp(join(tmpdir(), 'clip-analysis-help-'));
        try {
          await cutWindowAudio(plan.media, start, length, dir);
          const cues = await transcribeSpeech(dir, 'span.wav', model, length, AbortSignal.timeout(WINDOW_LEASE_MS * 4), plan.language, false,
            { threads, silences: windowSilences(plan.silences, start, length) });
          await store.put(`windows/${window.windowIndex}.json`, JSON.stringify({ cues: windowCues(cues, start) }));
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      });
    } finally {
      running = false;
      if (plans.size > 50) plans.clear();
    }
  };
}

/** `span.wav` (16 kHz mono) of [start, start + length] of the analysed audio, fetched from the platform. */
async function cutWindowAudio(media: ScanMedia, start: number, length: number, dir: string) {
  const from = media.offsetSec + start;
  const piece = join(dir, media.kind === 'hls' ? 'piece.ts' : 'piece.m4a');
  const pieceStart = media.kind === 'hls'
    ? await downloadHlsSection(media.url, from, from + length, piece)
    : await downloadMp4Section(media.url, from, from + length, piece);
  await run('ffmpeg', ['-y', '-v', 'error', '-ss', Math.max(0, from - pieceStart).toFixed(3), '-i', piece, '-t', length.toFixed(3),
    '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', 'span.wav'], { cwd: dir, timeout: cpuStepMs(120_000) });
}
