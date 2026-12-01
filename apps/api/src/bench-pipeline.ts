/**
 * Pipeline benchmark: analyses fixed recordings with the worker's own analyzer and prints how fast each
 * step ran. Run it before and after every speed change and keep the JSON it writes.
 *
 *   node dist/bench-pipeline.js [--captions] [--first-pass] [--share] [--platform YOUTUBE] <recording URL> [<recording URL> ...]
 *   (or set BENCH_URLS to a space-separated list)
 *
 * Needs what the worker needs: S3 storage, yt-dlp, ffmpeg and a local whisper model (or hosted transcription).
 * Platform captions are ignored unless --captions is given, so caption-less platforms are what is measured.
 * Results go to bench/<UTC timestamp>.json in the current directory. Nothing is written to the database.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { getHostedTranscriptionConfig } from './integrations/hosted-transcription.js';
import { getHighlightLlmConfig } from './integrations/llm-highlights.js';
import { getS3StorageConfig } from './integrations/storage.js';
import { createRecordingAnalyzer, type AnalysisCost } from './engines/editing/recording-analysis.js';
import { realtimeFactor } from './engines/editing/source-automation.js';
import { PrismaClient } from '@prisma/client';

interface BenchResult {
  url: string;
  status: string;
  recordingSec: number | null;
  wallSec: number;
  realtimeFactor: number | null;
  transcriptSource: string | null;
  rankedBy: string | null;
  stepsMs: Record<string, number> | null;
  windows: number;
  slowestWindowMs: number | null;
  error?: string;
}

const argv = process.argv.slice(2);

// Render mode: `--render <clip id> [<clip id> ...]` renders existing clips the way the worker would and
// prints each RENDER_STEPS line. The clip rows are not changed; each run stores one more MP4 and thumbnail
// in the clip's workspace folder, so use it on test workspaces only.
if (argv[0] === '--render') {
  const { PrismaClient } = await import('@prisma/client');
  const { produceClipMedia } = await import('./engines/editing/render-clip.js');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const renderStorage = getS3StorageConfig();
  if (!renderStorage) {
    console.error('S3 storage is not configured.');
    process.exit(2);
  }
  const prisma = new PrismaClient();
  let failed = false;
  // `--style <file>`: render with this style (EditingStyleSpec JSON) instead of the clip's own; the clip is not changed.
  const styleAt = argv.indexOf('--style');
  const styleJson = styleAt > 0 ? (await import('node:fs')).readFileSync(argv[styleAt + 1]!, 'utf8') : null;
  // `--layout <mode>`: render with this layout (for example CENTER_CROP_9_16) instead of the clip's own.
  const layoutAt = argv.indexOf('--layout');
  const layout = layoutAt > 0 ? argv[layoutAt + 1] : null;
  const ids = argv.slice(1).filter((arg, i) => !['--style', '--layout'].includes(arg) && !['--style', '--layout'].includes(argv[i] ?? ''));
  let keep = '';
  if (argv.includes('--keep')) keep = (await import('node:path')).resolve('bench-render-output');
  for (const id of ids.filter((arg) => arg !== '--keep')) {
    const found = await prisma.clipJob.findUnique({ where: { id } });
    if (!found) { console.error(`No clip ${id}`); failed = true; continue; }
    const styled = styleJson ? { ...found, editingStyleId: 'bench', styleJson } : found;
    const clip = layout ? { ...styled, layout } : styled;
    const directory = await mkdtemp(join(tmpdir(), 'bench-render-'));
    const started = Date.now();
    const stage = { message: '' };
    try {
      const media = await produceClipMedia(prisma, clip, renderStorage, directory, stage);
      console.log(`Rendered ${id}: ${Math.round((Date.now() - started) / 100) / 10} s for a ${media.durationSec} s clip`);
      // `--keep`: copy the finished MP4 to ./bench-render-output/<clip id>.mp4 to look at and listen to.
      if (keep) {
        const { copyFile, mkdir: makeDir } = await import('node:fs/promises');
        await makeDir(keep, { recursive: true });
        await copyFile(join(directory, 'output.mp4'), join(keep, `${id}.mp4`));
      }
    } catch (error) {
      failed = true;
      console.error(`Render of ${id} failed (${stage.message}):`, error instanceof Error ? error.message : error);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
  await prisma.$disconnect();
  process.exit(failed ? 1 : 0);
}

const captions = argv.includes('--captions');
const platformFlag = argv.indexOf('--platform');
const platform = platformFlag >= 0 ? (argv[platformFlag + 1] ?? 'YOUTUBE').toUpperCase() : 'YOUTUBE';
const urls = [
  // Without --platform, platformFlag + 1 is 0: the first URL was dropped.
  ...argv.filter((arg, i) => !arg.startsWith('--') && (platformFlag < 0 || i !== platformFlag + 1)),
  ...(process.env['BENCH_URLS'] ?? '').split(/\s+/).filter(Boolean),
];
if (!urls.length) {
  console.error('Give one or more recording URLs (arguments or BENCH_URLS).');
  process.exit(2);
}

const storage = getS3StorageConfig();
if (!storage) {
  console.error('S3 storage is not configured.');
  process.exit(2);
}
const modelPath = (process.env['RECORDING_WHISPER_MODEL'] || process.env['YOUTUBE_WHISPER_MODEL'])?.trim() || undefined;
// --share: other workers (or `node dist/scan-helper.js`) may help transcribe, through the database (shared-scan.ts).
const prisma = argv.includes('--share') ? new PrismaClient() : undefined;
const analyze = createRecordingAnalyzer({
  prisma,
  modelPath, asr: getHostedTranscriptionConfig(), llm: getHighlightLlmConfig(),
  scanModelPath: process.env['WHISPER_SCAN_MODEL']?.trim() || undefined,
  scanModelPathEn: process.env['WHISPER_SCAN_MODEL_EN']?.trim() || undefined,
});
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const results: BenchResult[] = [];

for (const [index, url] of urls.entries()) {
  const started = Date.now();
  try {
    const outcome = await analyze({
      platform, videoUrl: url, title: `Benchmark ${index + 1}`, spokenLanguage: 'auto', requiredTopics: [], bannedKeywords: [],
      score: () => 50, maxRecordingSec: 12 * 3600, candidatePool: 3, skipCaptions: !captions, firstPass: argv.includes('--first-pass'),
    }, storage, `bench/${stamp}/${index}`);
    const wallMs = Date.now() - started;
    const cost: AnalysisCost | null = outcome.status === 'READY' ? outcome.cost : null;
    results.push({
      url, status: outcome.status,
      recordingSec: cost?.recordingSec ?? (outcome.status === 'TOO_LONG' ? outcome.durationSec : null),
      wallSec: Math.round(wallMs / 100) / 10,
      realtimeFactor: cost ? realtimeFactor(cost.recordingSec, wallMs) : null,
      transcriptSource: cost?.transcriptSource ?? null, rankedBy: cost?.rankedBy ?? null,
      stepsMs: cost?.stepsMs ?? null, windows: cost?.windowMs?.length ?? 0,
      slowestWindowMs: cost?.windowMs?.length ? Math.max(...cost.windowMs) : null,
    });
  } catch (error) {
    results.push({
      url, status: 'FAILED', recordingSec: null, wallSec: Math.round((Date.now() - started) / 100) / 10, realtimeFactor: null,
      transcriptSource: null, rankedBy: null, stepsMs: null, windows: 0, slowestWindowMs: null,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

const environment = {
  cores: availableParallelism(), workerConcurrency: process.env['WORKER_CONCURRENCY'] ?? '2',
  whisperThreads: process.env['WHISPER_THREADS'] ?? 'auto', threadsPerProcess: process.env['WHISPER_THREADS_PER_PROCESS'] ?? '2',
  scanModel: process.env['WHISPER_SCAN_MODEL'] ?? null, scanModelEn: process.env['WHISPER_SCAN_MODEL_EN'] ?? null,
  transcribeShare: process.env['ANALYSIS_TRANSCRIBE_SHARE'] ?? '1', model: modelPath ?? null, captions, platform,
};
console.table(results.map(r => ({
  recording: r.url.slice(0, 60), status: r.status, 'length (min)': r.recordingSec ? Math.round(r.recordingSec / 6) / 10 : '-',
  'wall (s)': r.wallSec, 'x real time': r.realtimeFactor ?? '-', source: r.transcriptSource ?? '-',
  'transcribe (s)': r.stepsMs?.['transcribe'] ? Math.round(r.stepsMs['transcribe'] / 1000) : '-',
  'signals (s)': r.stepsMs?.['signals'] ? Math.round(r.stepsMs['signals'] / 1000) : '-',
  'diarize (s)': r.stepsMs?.['diarize'] ? Math.round(r.stepsMs['diarize'] / 1000) : '-',
})));
await mkdir('bench', { recursive: true });
const file = join('bench', `${stamp}.json`);
await writeFile(file, JSON.stringify({ at: new Date().toISOString(), environment, results }, null, 2));
console.log(`Saved ${file}`);
process.exit(results.some(r => r.status === 'FAILED') ? 1 : 0);
