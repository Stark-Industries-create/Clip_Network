/**
 * Highlight discovery evaluation (docs/HIGHLIGHT_DISCOVERY_PLAN.md, D0). Run it before and after every
 * change to discovery and keep the reports; a change ships only when the summary improves.
 *
 *   node dist/discovery-eval.js run [--cases eval/discovery/data/cases.json] [--mode CANDIDATES|CHOSEN]
 *                                   [--k 5,10,20] [--iou 0.5] [--baseline <report.json>] [--out eval/discovery/reports]
 *   node dist/discovery-eval.js weak-labels [--days 90] [--workspace <id>] [--limit 200] [--out eval/discovery/data/weak-cases.json]
 *
 * `run` reads the cases file and each case's analysis manifest (copied locally; nothing is downloaded),
 * writes <out>/<UTC timestamp>-<mode>.json and prints the summary. With --baseline it prints what changed
 * and exits 1 when any metric got worse. `weak-labels` needs DATABASE_URL; it reads review history and
 * writes cases whose manifests still have to be fetched from storage (their manifestKey).
 * Format and labelling rules: apps/api/eval/discovery/README.md.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { compareSummaries } from './services/discovery-metrics.js';
import { loadCases, runEvaluation, type EvalMode, type EvalReport } from './services/discovery-eval.js';
import { weakLabelCases } from './services/discovery-weak-labels.js';
import { createPrismaClient } from './db.js';

const [command, ...rest] = process.argv.slice(2);
const flag = (name: string, fallback?: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 && rest[i + 1] !== undefined ? rest[i + 1]! : fallback;
};
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

async function run() {
  const mode = (flag('mode', 'CANDIDATES')!.toUpperCase()) as EvalMode;
  if (mode !== 'CANDIDATES' && mode !== 'CHOSEN' && mode !== 'CASCADE') throw new Error('--mode must be CANDIDATES, CHOSEN or CASCADE');
  const ks = flag('k', '5,10,20')!.split(',').map(Number).filter((k) => Number.isInteger(k) && k > 0);
  const cases = await loadCases(flag('cases', 'eval/discovery/data/cases.json')!);
  const report = await runEvaluation(cases, { mode, ks, iou: Number(flag('iou', '0.5')) });
  const outDir = flag('out', 'eval/discovery/reports')!;
  await mkdir(outDir, { recursive: true });
  const file = join(outDir, `${stamp()}-${mode.toLowerCase()}.json`);
  await writeFile(file, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ report: file, summary: report.summary, weakSummary: report.weakSummary,
    failed: report.cases.filter((c) => c.error).map((c) => ({ id: c.id, error: c.error })) }, null, 2));
  if (report.cases.every((c) => c.error)) {
    console.error('No case could be scored: fetch the manifests into eval/discovery/data/ first.');
    return 1;
  }
  const baselinePath = flag('baseline');
  if (!baselinePath) return 0;
  const baseline = JSON.parse(await readFile(baselinePath, 'utf8')) as EvalReport;
  if (baseline.mode !== report.mode) throw new Error(`Baseline mode ${baseline.mode} differs from ${report.mode}`);
  const changes = compareSummaries(baseline.summary, report.summary);
  console.table(changes);
  return changes.some((c) => c.verdict === 'REGRESSED') ? 1 : 0;
}

async function weakLabels() {
  const prisma = createPrismaClient('worker');
  try {
    const days = Number(flag('days', '90'));
    const cases = await weakLabelCases(prisma, {
      since: new Date(Date.now() - days * 86_400_000), workspaceId: flag('workspace'), limit: Number(flag('limit', '200')),
    });
    const out = flag('out', 'eval/discovery/data/weak-cases.json')!;
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, JSON.stringify({ version: 1, cases }, null, 2));
    console.log(JSON.stringify({ written: out, recordings: cases.length, labels: cases.reduce((n, c) => n + c.labels.length, 0) }));
    return 0;
  } finally {
    await prisma.$disconnect();
  }
}

const commands: Record<string, () => Promise<number>> = { run, 'weak-labels': weakLabels };
const action = command ? commands[command] : undefined;
if (!action) {
  console.error('Usage: node dist/discovery-eval.js run|weak-labels [options] (see the comment at the top of src/discovery-eval.ts)');
  process.exit(2);
}
action().then((code) => process.exit(code)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(2);
});
