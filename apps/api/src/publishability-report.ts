/**
 * First-pass publishability and correction report over creators' review history (services/publishability.ts).
 *
 *   node dist/publishability-report.js [--days 90] [--workspace <id>] [--json <report.json>]
 *
 * Needs DATABASE_URL. Reads engine clips made in the last --days, prints the report as JSON and, with --json,
 * writes it to that file. Reads only; changes nothing.
 */
import { writeFile } from 'node:fs/promises';
import { createPrismaClient } from './db.js';
import { loadClipHistories, publishabilityReport } from './services/publishability.js';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main() {
  const days = Number(flag('days') ?? '90');
  if (!Number.isFinite(days) || days <= 0) throw new Error('--days must be a positive number');
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const workspaceId = flag('workspace');
  const prisma = createPrismaClient('worker');
  try {
    const clips = await loadClipHistories(prisma, { since, workspaceId });
    const report = { since: since.toISOString(), days, ...(workspaceId ? { workspaceId } : {}), ...publishabilityReport(clips) };
    const json = JSON.stringify(report, null, 2);
    console.log(json);
    const out = flag('json');
    if (out) await writeFile(out, json);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
