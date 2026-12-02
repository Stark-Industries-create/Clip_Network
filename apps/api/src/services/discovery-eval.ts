import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { AUTO_CLIP_LENGTHS } from '@clip-network/shared';
import { chooseForWorkspace, DEFAULT_CHOICE, parseTranscript, pickForRecording, type SourceTranscript } from '../engines/editing/source-automation.js';
import { aggregate, evaluateRecording, type PredictedMoment, type RecordingMetrics } from './discovery-metrics.js';
import { discoverHighlights, modelPrices, type DiscoveryTier } from '../engines/discovery/cascade.js';
import { getJudgeConfig } from '../engines/discovery/judge.js';

/**
 * The highlight discovery evaluation (docs/HIGHLIGHT_DISCOVERY_PLAN.md, D0): a golden set of recordings
 * with labelled moments, run against what the pipeline proposes for each, summarized so every change to
 * discovery can be compared with the last baseline. Format and labelling rules: apps/api/eval/discovery/README.md.
 */

export const EVAL_FORMATS = ['PODCAST', 'JUST_CHATTING', 'GAMEPLAY', 'MULTI_SPEAKER', 'IRL', 'OTHER'] as const;
export type EvalFormat = (typeof EVAL_FORMATS)[number];

export interface EvalLabel {
  startSec: number;
  endSec: number;
  /** Where the setup the moment needs begins, when earlier than startSec. */
  setupStartSec?: number | undefined;
  /** Where the payoff ends, when later than endSec. */
  payoffEndSec?: number | undefined;
  standalone?: boolean | undefined;
  labeller?: string | undefined;
  note?: string | undefined;
}

export interface EvalCase {
  id: string;
  title: string;
  language: string;
  format: EvalFormat;
  durationSec?: number | undefined;
  /** The analysis manifest (transcript.json from shared analysis storage), relative to the cases file. */
  manifest?: string | undefined;
  /** Where the manifest lives in object storage, for fetching it into eval/discovery/data/. */
  manifestKey?: string | undefined;
  /** HUMAN: labelled from the whole recording. WEAK: derived from review history (only moments the pipeline already picked). */
  labelSource: 'HUMAN' | 'WEAK';
  labels: EvalLabel[];
  /** Moments a person rejected; reported, never counted as misses. */
  negatives: { startSec: number; endSec: number }[];
}

function invalid(where: string, message: string): never {
  throw new Error(`${where}: ${message}`);
}

function span(raw: unknown, where: string) {
  const s = raw as Record<string, unknown>;
  const start = s?.['startSec'];
  const end = s?.['endSec'];
  if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end) || start < 0) {
    invalid(where, 'startSec and endSec must be numbers of seconds');
  }
  if (end <= start) invalid(where, 'endSec must be after startSec');
  return { startSec: start, endSec: end };
}

const optionalNumber = (v: unknown, where: string) => {
  if (v === undefined) return undefined;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : invalid(where, 'must be a number of seconds');
};

/** Validate the cases file (format: apps/api/eval/discovery/README.md). */
export function parseCases(raw: unknown): EvalCase[] {
  const file = raw as { version?: unknown; cases?: unknown };
  if (file?.version !== 1) invalid('cases file', 'version must be 1');
  if (!Array.isArray(file.cases) || !file.cases.length) invalid('cases file', 'cases must be a non-empty list');
  const ids = new Set<string>();
  return file.cases.map((entry: unknown, i: number) => {
    const c = entry as Record<string, unknown>;
    const where = `case ${i + 1}`;
    if (typeof c['id'] !== 'string' || !c['id']) invalid(where, 'id is required');
    const id = c['id'] as string;
    if (ids.has(id)) invalid(where, `duplicate id ${id}`);
    ids.add(id);
    const format = (c['format'] ?? 'OTHER') as EvalFormat;
    if (!(EVAL_FORMATS as readonly string[]).includes(format)) invalid(`case ${id}`, `format must be one of ${EVAL_FORMATS.join(', ')}`);
    const labelSource = (c['labelSource'] ?? 'HUMAN') as EvalCase['labelSource'];
    if (labelSource !== 'HUMAN' && labelSource !== 'WEAK') invalid(`case ${id}`, 'labelSource must be HUMAN or WEAK');
    if (!Array.isArray(c['labels']) || !c['labels'].length) invalid(`case ${id}`, 'needs at least one label');
    const labels = (c['labels'] as unknown[]).map((rawLabel, j) => {
      const at = `case ${id} label ${j + 1}`;
      const l = rawLabel as Record<string, unknown>;
      if (l['standalone'] !== undefined && typeof l['standalone'] !== 'boolean') invalid(at, 'standalone must be true or false');
      return {
        ...span(l, at),
        setupStartSec: optionalNumber(l['setupStartSec'], `${at} setupStartSec`), payoffEndSec: optionalNumber(l['payoffEndSec'], `${at} payoffEndSec`),
        standalone: l['standalone'] as boolean | undefined,
        labeller: typeof l['labeller'] === 'string' ? l['labeller'] : undefined, note: typeof l['note'] === 'string' ? l['note'] : undefined,
      };
    });
    const negatives = Array.isArray(c['negatives']) ? (c['negatives'] as unknown[]).map((n, j) => span(n, `case ${id} negative ${j + 1}`)) : [];
    return {
      id, title: typeof c['title'] === 'string' ? c['title'] : '', language: typeof c['language'] === 'string' ? c['language'] : 'en', format,
      durationSec: optionalNumber(c['durationSec'], `case ${id} durationSec`),
      manifest: typeof c['manifest'] === 'string' && c['manifest'] ? c['manifest'] : undefined,
      manifestKey: typeof c['manifestKey'] === 'string' ? c['manifestKey'] : undefined,
      labelSource, labels, negatives,
    };
  });
}

/** Read and validate a cases file; manifest paths become absolute, relative to the file. */
export async function loadCases(path: string): Promise<EvalCase[]> {
  return parseCases(JSON.parse(await readFile(path, 'utf8'))).map((c) => ({
    ...c, ...(c.manifest ? { manifest: isAbsolute(c.manifest) ? c.manifest : resolve(dirname(path), c.manifest) } : {}),
  }));
}

/**
 * What is evaluated:
 * - CANDIDATES: every moment the analysis kept for the recording (its candidate pool), by rank. Measures recall.
 * - CHOSEN: what a workspace with default settings would clip from it. Measures the final picks.
 */
export type EvalMode = 'CANDIDATES' | 'CHOSEN' | 'CASCADE';

/**
 * CASCADE: run the discovery cascade (engines/discovery/cascade.ts) on the manifest's transcript and signals,
 * as analysis would with DISCOVERY_CASCADE=on, so it can be measured before it is switched on. Uses the
 * discovery model when DISCOVERY_LLM_* / HIGHLIGHT_LLM_* are set (that costs model calls), the cheap stages otherwise.
 */
export async function cascadePredictions(manifest: SourceTranscript, tier: DiscoveryTier = 'PRO'): Promise<PredictedMoment[]> {
  const { highlights } = await discoverHighlights({
    cues: manifest.cues, durationSec: manifest.durationSec, pauses: manifest.pauses ?? [],
    band: { minSec: 10, targetSec: 30, maxSec: 90 }, score: () => 50, markers: { loud: manifest.peaks ?? [] },
    tier, judge: getJudgeConfig(), prices: modelPrices(), maxResults: Math.max(10, Math.ceil(manifest.durationSec / 600) * 3),
  });
  return highlights.map((h) => ({ startSec: h.startSec, endSec: h.endSec, score: h.rank, text: h.transcript }));
}

const passAll = () => ({ passed: true, score: 100, matchedTopics: [] as string[] });

export function predictionsFor(manifest: SourceTranscript, mode: Exclude<EvalMode, 'CASCADE'>): PredictedMoment[] {
  const picks = mode === 'CHOSEN'
    ? chooseForWorkspace(manifest, passAll, DEFAULT_CHOICE)
    : pickForRecording(manifest, () => 50, AUTO_CLIP_LENGTHS);
  return picks.map((h) => ({ startSec: h.startSec, endSec: h.endSec, score: h.rank, text: h.transcript }));
}

/** Analysis cost and speed recorded in the manifest (AnalysisCost), when present. */
export interface CaseCost {
  recordingSec: number | null;
  wallSec: number | null;
  transcriptSource: string | null;
  rankedBy: string | null;
  llmInputTokens: number | null;
  llmOutputTokens: number | null;
}

function costOf(raw: unknown): CaseCost {
  const cost = ((raw as { cost?: Record<string, unknown> })?.cost ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  return {
    recordingSec: num(cost['recordingSec']), wallSec: num(cost['wallSec']), transcriptSource: str(cost['transcriptSource']),
    rankedBy: str(cost['rankedBy']), llmInputTokens: num(cost['llmInputTokens']), llmOutputTokens: num(cost['llmOutputTokens']),
  };
}

export interface CaseResult {
  id: string;
  format: EvalCase['format'];
  language: string;
  labelSource: EvalCase['labelSource'];
  metrics: RecordingMetrics;
  /** Predictions inside a rejected moment (from review history). */
  rejectedPicked: number;
  cost: CaseCost;
  error?: string;
}

export interface EvalReport {
  version: 1;
  createdAt: string;
  mode: EvalMode;
  ks: number[];
  iou: number;
  /** Over HUMAN-labelled cases: the numbers changes are judged by. */
  summary: Record<string, number | null>;
  /** Over WEAK cases (biased toward what the pipeline already picks; recall is not meaningful there). */
  weakSummary: Record<string, number | null>;
  /** HUMAN cases per format. */
  byFormat: Record<string, Record<string, number | null>>;
  cases: CaseResult[];
}

const overlaps = (a: { startSec: number; endSec: number }, b: { startSec: number; endSec: number }) => a.startSec < b.endSec && b.startSec < a.endSec;

function withSpeed(results: readonly CaseResult[]) {
  const summary = aggregate(results.map((r) => r.metrics));
  const speeds = results.flatMap((r) => (r.cost.wallSec !== null && r.cost.recordingSec ? [r.cost.wallSec / (r.cost.recordingSec / 3600)] : []));
  summary['wallSecPerRecordingHour'] = speeds.length ? Math.round(speeds.reduce((s, x) => s + x, 0) / speeds.length) : null;
  summary['cases'] = results.length;
  return summary;
}

export interface RunOptions {
  mode?: EvalMode;
  ks?: number[];
  iou?: number;
  /** Reads a manifest file; replaceable in tests. */
  readManifest?: (path: string) => Promise<unknown>;
  now?: Date;
}

export async function runEvaluation(cases: readonly EvalCase[], options: RunOptions = {}): Promise<EvalReport> {
  const mode = options.mode ?? 'CANDIDATES';
  const ks = options.ks ?? [5, 10, 20];
  const iou = options.iou ?? 0.5;
  const read = options.readManifest ?? (async (path: string) => JSON.parse(await readFile(path, 'utf8')) as unknown);
  const results: CaseResult[] = [];
  for (const c of cases) {
    const base = { id: c.id, format: c.format, language: c.language, labelSource: c.labelSource };
    try {
      if (!c.manifest) throw new Error('No manifest file for this case (fetch it into eval/discovery/data/ first).');
      const raw = await read(c.manifest);
      const manifest = parseTranscript(raw);
      const predictions = mode === 'CASCADE' ? await cascadePredictions(manifest) : predictionsFor(manifest, mode);
      results.push({
        ...base, metrics: evaluateRecording(c.labels, predictions, ks, iou),
        rejectedPicked: predictions.filter((p) => c.negatives.some((n) => overlaps(p, n))).length, cost: costOf(raw),
      });
    } catch (error) {
      results.push({
        ...base, metrics: evaluateRecording(c.labels, [], ks, iou), rejectedPicked: 0, cost: costOf(null),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const human = results.filter((r) => r.labelSource === 'HUMAN' && !r.error);
  const byFormat: Record<string, Record<string, number | null>> = {};
  for (const format of new Set(human.map((r) => r.format))) byFormat[format] = withSpeed(human.filter((r) => r.format === format));
  return {
    version: 1, createdAt: (options.now ?? new Date()).toISOString(), mode, ks, iou,
    summary: withSpeed(human), weakSummary: withSpeed(results.filter((r) => r.labelSource === 'WEAK' && !r.error)), byFormat, cases: results,
  };
}
