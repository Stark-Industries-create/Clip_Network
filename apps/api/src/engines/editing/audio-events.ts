import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

/** Audience reactions the YAMNet sidecar (scripts/audio-events.py) reports. */
export type AudioEventKind = 'LAUGHTER' | 'APPLAUSE' | 'CHEERING' | 'SCREAMING';

/** One reaction frame: recording seconds, kind, and the model's score (0..1). */
export interface AudioEvent { t: number; kind: AudioEventKind; score: number }

export interface AudioEventsConfig {
  /** Interpreter that runs the script (a Python with TensorFlow Hub, or any runtime in tests). */
  python: string;
  script: string;
  /** Local YAMNet SavedModel directory or hub URL; the script falls back to TF Hub. */
  model?: string;
  /** Frames scoring below this are dropped by the sidecar. */
  minScore: number;
}

const KINDS: ReadonlySet<string> = new Set<AudioEventKind>(['LAUGHTER', 'APPLAUSE', 'CHEERING', 'SCREAMING']);

/**
 * Audio event detection is opt-in. The worker image carries YAMNet for MediaPipe (AUDIO_EVENTS_MODEL, a .tflite file),
 * which needs no TensorFlow; any other model path or address runs through TensorFlow and TF Hub.
 */
export function audioEventsConfig(env: NodeJS.ProcessEnv = process.env): AudioEventsConfig | null {
  if (env['AUDIO_EVENTS_ENABLED']?.trim().toLowerCase() !== 'true') return null;
  const minScore = Number(env['AUDIO_EVENTS_MIN_SCORE']);
  const model = env['AUDIO_EVENTS_MODEL']?.trim();
  return {
    python: env['AUDIO_EVENTS_PYTHON']?.trim() || env['YOUTUBE_SOURCE_PYTHON']?.trim() || env['PYTHON']?.trim() || 'python3',
    script: fileURLToPath(new URL('../../../scripts/audio-events.py', import.meta.url)),
    ...(model ? { model } : {}),
    minScore: Number.isFinite(minScore) && minScore > 0 && minScore <= 1 ? minScore : 0.3,
  };
}

/** Validates the sidecar's JSON: malformed entries are dropped, scores clamped to 0..1, sorted by time. */
export function parseAudioEvents(stdout: string): AudioEvent[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error('Audio event detection printed invalid JSON');
  }
  const list = (parsed as { events?: unknown } | null)?.events;
  if (!Array.isArray(list)) throw new Error('Audio event detection printed no events list');
  const events: AudioEvent[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const { t, kind, score } = entry as Record<string, unknown>;
    if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) continue;
    if (typeof kind !== 'string' || !KINDS.has(kind)) continue;
    if (typeof score !== 'number' || !Number.isFinite(score)) continue;
    events.push({ t, kind: kind as AudioEventKind, score: Math.min(1, Math.max(0, score)) });
  }
  return events.sort((a, b) => a.t - b.t);
}

/**
 * Runs the sidecar on a 16 kHz mono WAV. offsetSec shifts the times when the WAV is a section of
 * the recording. Throws when the script fails, times out or prints something unusable.
 */
export async function detectAudioEvents(wavPath: string, config: AudioEventsConfig,
  options: { offsetSec?: number; timeoutMs?: number } = {}): Promise<AudioEvent[]> {
  const args = [config.script, wavPath, '--min-score', String(config.minScore), '--offset', String(options.offsetSec ?? 0),
    ...(config.model ? ['--model', config.model] : [])];
  try {
    // A 4 h recording is about 30k frames; the merged event list stays far below 8 MB.
    const { stdout } = await promisify(execFile)(config.python, args,
      { timeout: options.timeoutMs ?? 30 * 60_000, maxBuffer: 8 * 1024 * 1024 });
    return parseAudioEvents(stdout);
  } catch (error) {
    // execFile errors repeat the whole command line; the tool's own last stderr line is the cause.
    const failure = error as { code?: unknown; stderr?: unknown };
    const stderr = typeof failure.stderr === 'string' ? failure.stderr.trim().split(/\r?\n/).at(-1) ?? '' : '';
    if (!stderr) throw error;
    throw new Error(`Audio event detection failed (${String(failure.code ?? 'error')}): ${stderr.slice(0, 300)}`, { cause: error });
  }
}

const KIND_WEIGHT: Record<AudioEventKind, number> = { LAUGHTER: 1, APPLAUSE: 0.9, CHEERING: 0.9, SCREAMING: 0.8 };

/**
 * Recording seconds of distinct reaction moments. Events whose weighted score (laughter 1.0,
 * applause and cheering 0.9, screaming 0.8) reaches minScore are grouped when they fall within
 * gapSec of the previous one; each group yields the time of its strongest event.
 */
export function audioEventPeaks(events: readonly AudioEvent[], { minScore = 0.5, gapSec = 8 }: { minScore?: number; gapSec?: number } = {}): number[] {
  const strong = events
    .map((event) => ({ t: event.t, weight: event.score * KIND_WEIGHT[event.kind] }))
    .filter((event) => Number.isFinite(event.weight) && event.weight >= minScore)
    .sort((a, b) => a.t - b.t);
  const peaks: number[] = [];
  let best: { t: number; weight: number } | null = null;
  let lastT = -Infinity;
  for (const event of strong) {
    if (best && event.t - lastT > gapSec) {
      peaks.push(best.t);
      best = null;
    }
    if (!best || event.weight > best.weight) best = event;
    lastT = event.t;
  }
  if (best) peaks.push(best.t);
  return peaks;
}
