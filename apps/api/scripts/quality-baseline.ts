/**
 * Label-free quality baseline for the clips a workspace with default settings would get from each recording.
 *
 *   npx tsx scripts/quality-baseline.ts <folder of transcript.json manifests> [--fresh] [--src <engine src root>] [--json <report.json>]
 *
 * Reads every analysis manifest in the folder (the transcript.json analysis writes), chooses clips the way a
 * workspace with default settings does (chooseForWorkspace, every topic passing), and measures each clip on the
 * recording's own lines and measured pauses. Nothing here needs human labels, so these are proxies, not quality: they
 * catch cuts that open or close mid-thought or through speech, near-duplicates and empty recordings, and give a number
 * to compare the next change with. Recall of the moments people would have picked needs the labelled set
 * (eval/discovery/README.md).
 *
 * With --fresh, the moments stored at analysis time (made by whichever engine version ran then) are dropped and
 * picked again from the lines, so the numbers describe the engine under --src (default: this checkout's src). The
 * yardstick (flow, openings, sentence ends) always comes from this checkout, so an older src copy is measured the
 * same way.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SENTENCE_END, type TimedSpeechCue } from '@clip-network/clip-engine';
import { flowCheck, hookStrength, opensDependent } from '../src/engines/editing/clip-context.js';

const args = process.argv.slice(2);
const valueOf = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const folder = args.find((a, i) => !a.startsWith('--') && !['--json', '--src'].includes(args[i - 1] ?? ''));
const jsonOut = valueOf('--json');
const fresh = args.includes('--fresh');
const srcRoot = resolve(valueOf('--src') ?? 'src');
if (!folder) throw new Error('Usage: quality-baseline.ts <folder> [--fresh] [--src <engine src root>] [--json <report.json>]');

const engine = await import(pathToFileURL(resolve(srcRoot, 'engines/editing/source-automation.ts')).href) as
  typeof import('../src/engines/editing/source-automation.js');
const passAll = () => ({ passed: true, score: 100, matchedTopics: [] as string[] });
/** A cut lands inside a line when the line runs on more than this far past the cut. */
const INSIDE_SEC = 0.3;

interface Pause { startSec: number; endSec: number }
interface ClipRow {
  durationSec: number;
  opensMidThought: boolean;
  endsMidSentence: boolean;
  /** The edge is inside a line and not in a measured pause: the cut is heard. Line times alone are too coarse. */
  startCutsSpeech: boolean;
  endCutsSpeech: boolean;
  flow: number | null;
  hook: number;
}

function cutsSpeech(cues: readonly TimedSpeechCue[], pauses: readonly Pause[], at: number) {
  if (!cues.some((c) => c.startSec < at - INSIDE_SEC && c.endSec > at + INSIDE_SEC)) return false;
  return !pauses.some((p) => p.startSec <= at + 0.02 && p.endSec >= at - 0.02);
}

/**
 * Openings and endings are read from the clip's own lines (what its captions show). Line times are coarser than the
 * audio, so the recording's lines around a cut are only used to ask whether the speaker carries on right after.
 */
function measure(cues: readonly TimedSpeechCue[], pauses: readonly Pause[], clip: { startSec: number; endSec: number; cues: readonly TimedSpeechCue[] }): ClipRow {
  const { startSec, endSec } = clip;
  const own = clip.cues;
  const last = own.at(-1);
  const lastEnd = last ? startSec + last.endSec : endSec;
  const next = cues.find((c) => c.startSec >= lastEnd - 0.05);
  const text = own.map((c) => c.text).join(' ');
  return {
    durationSec: endSec - startSec,
    opensMidThought: own.length ? opensDependent(text) : false,
    // Mid-sentence only when the speaker carries on within 1.5 s; a thought left hanging before a long pause is not cut.
    endsMidSentence: last && next ? !SENTENCE_END.test(last.text.trim()) && next.startSec - lastEnd < 1.5 : false,
    startCutsSpeech: cutsSpeech(cues, pauses, startSec),
    endCutsSpeech: cutsSpeech(cues, pauses, endSec),
    flow: flowCheck(cues, startSec, endSec)?.score ?? null,
    hook: hookStrength(text),
  };
}

/** Pairs of clips from one recording that share more than half of the shorter one's time. */
function overlappingPairs(clips: readonly { startSec: number; endSec: number }[]) {
  let pairs = 0;
  for (let i = 0; i < clips.length; i++) {
    for (let j = i + 1; j < clips.length; j++) {
      const a = clips[i]!;
      const b = clips[j]!;
      const shared = Math.min(a.endSec, b.endSec) - Math.max(a.startSec, b.startSec);
      if (shared > 0.5 * Math.min(a.endSec - a.startSec, b.endSec - b.startSec)) pairs++;
    }
  }
  return pairs;
}

const rows: ClipRow[] = [];
let recordings = 0;
let hours = 0;
let empty = 0;
let duplicatePairs = 0;
let withPauses = 0;
for (const name of (await readdir(folder)).filter((f) => f.endsWith('.json')).sort()) {
  const parsed = engine.parseTranscript(JSON.parse(await readFile(join(folder, name), 'utf8')));
  if (!parsed) continue;
  const manifest = fresh ? { ...parsed, highlights: [] } : parsed;
  recordings++;
  hours += manifest.durationSec / 3600;
  if (manifest.pauses?.length) withPauses++;
  const clips = engine.chooseForWorkspace(manifest, passAll, engine.DEFAULT_CHOICE);
  if (!clips.length) empty++;
  duplicatePairs += overlappingPairs(clips);
  for (const clip of clips) rows.push(measure(manifest.cues, manifest.pauses ?? [], clip));
}

const n = rows.length;
const share = (pick: (r: ClipRow) => boolean) => (n ? Math.round((rows.filter(pick).length / n) * 1000) / 10 : 0);
const flows = rows.flatMap((r) => (r.flow === null ? [] : [r.flow]));
const sorted = [...rows.map((r) => r.durationSec)].sort((a, b) => a - b);
const quantile = (q: number) => (sorted.length ? Math.round(sorted[Math.floor(q * (sorted.length - 1))]!) : 0);
const report = {
  moments: fresh ? `picked again by ${srcRoot}` : 'stored at analysis time',
  recordings, recordingsWithPauses: withPauses, hours: Math.round(hours * 10) / 10, clips: n,
  clipsPerHour: hours ? Math.round((n / hours) * 10) / 10 : 0,
  recordingsWithNoClip: empty,
  lengthSec: { p10: quantile(0.1), median: quantile(0.5), p90: quantile(0.9) },
  percent: {
    opensMidThought: share((r) => r.opensMidThought),
    endsMidSentence: share((r) => r.endsMidSentence),
    startCutsSpeech: share((r) => r.startCutsSpeech),
    endCutsSpeech: share((r) => r.endCutsSpeech),
    flowBelow70: flows.length ? Math.round((flows.filter((f) => f < 70).length / flows.length) * 1000) / 10 : 0,
  },
  meanFlow: flows.length ? Math.round(flows.reduce((s, f) => s + f, 0) / flows.length) : null,
  meanHook: n ? Math.round((rows.reduce((s, r) => s + r.hook, 0) / n) * 100) / 100 : 0,
  overlappingPairs: duplicatePairs,
};
console.log(JSON.stringify(report, null, 2));
if (jsonOut) await writeFile(jsonOut, JSON.stringify(report, null, 2));
