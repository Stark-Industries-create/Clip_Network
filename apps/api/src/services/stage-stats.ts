/**
 * Rolling per-stage durations in this process (analysis steps, render steps, whole tasks), logged by the
 * worker in `QUEUE_METRICS`. No imports, so any pipeline module can record into it.
 */
const SAMPLES = 200;
const samples = new Map<string, number[]>();

/** Keep one duration (ms) for a stage such as `render.transcribe` or `task.RENDER`; the last 200 per stage. */
export function recordDuration(stage: string, ms: number) {
  if (!Number.isFinite(ms) || ms < 0) return;
  const list = samples.get(stage) ?? [];
  list.push(ms);
  if (list.length > SAMPLES) list.splice(0, list.length - SAMPLES);
  samples.set(stage, list);
}

/** Keep every step of one run (`ANALYSIS_STEPS` or `RENDER_STEPS`) under `prefix.step`. */
export function recordStages(prefix: string, steps: Record<string, number>) {
  for (const [name, ms] of Object.entries(steps)) recordDuration(`${prefix}.${name}`, ms);
}

/** Nearest-rank percentile of sorted values. Pure, for tests. */
export function percentile(sorted: readonly number[], p: number) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}

/** Count, p50 and p95 (ms) per stage this process has seen. */
export function stageSummary() {
  const out: Record<string, { n: number; p50: number | null; p95: number | null }> = {};
  for (const [stage, list] of [...samples.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const sorted = [...list].sort((a, b) => a - b);
    out[stage] = { n: sorted.length, p50: percentile(sorted, 50), p95: percentile(sorted, 95) };
  }
  return out;
}

/** For tests. */
export function resetStageSamples() {
  samples.clear();
}
