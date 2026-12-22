/**
 * Do the engine's picks land where viewers of the recording actually went back to watch?
 *
 *   npx tsx scripts/replay-eval.ts <folder of transcript.json manifests> <folder of replay graphs> [--weights 0,12,24]
 *
 * Replay graphs are `<videoId>.json` files with yt-dlp's `heatmap` for that video (metadata only, no media):
 *
 *   yt-dlp --skip-download --print '{"heatmap":%(heatmap)j}' <url>
 *
 * Each pick gets a percentile: the share of equally long stretches of the same recording that were replayed less. Random
 * picks average 0.5. Weight 0 is the text rules alone, and its score is a fair test of them. With a weight the graph is
 * both an input and the yardstick, so that score only shows how far the picks follow viewers; read it next to the
 * label-free quality columns, which the graph does not feed.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SENTENCE_END } from '@clip-network/clip-engine';
import { flowCheck, hookStrength, opensDependent } from '../src/engines/editing/clip-context.js';
import { parseTranscript, selectHighlights } from '../src/engines/editing/source-automation.js';
import { replaySlices, viewerInterest, VIEWER_INTEREST_WEIGHT, type ReplaySlice } from '../src/engines/editing/viewer-interest.js';

const [manifests, graphs] = process.argv.slice(2);
if (!manifests || !graphs) throw new Error('Usage: replay-eval.ts <manifests folder> <replay graphs folder> [--weights 0,12,24]');
const weightsArg = process.argv.indexOf('--weights');
const weights = weightsArg > 0 ? process.argv[weightsArg + 1]!.split(',').map(Number) : [0, VIEWER_INTEREST_WEIGHT];
/** Shorter videos hold one or two clips, which says nothing about choosing between moments. */
const MIN_SEC = 15 * 60;
const average = (values: readonly number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);

function replayed(slices: readonly ReplaySlice[], startSec: number, endSec: number) {
  let sum = 0;
  let covered = 0;
  for (const s of slices) {
    const shared = Math.min(endSec, s.endSec) - Math.max(startSec, s.startSec);
    if (shared > 0) { sum += shared * s.value; covered += shared; }
  }
  return covered ? sum / covered : 0;
}

function percentile(slices: readonly ReplaySlice[], durationSec: number, startSec: number, endSec: number) {
  const value = replayed(slices, startSec, endSec);
  const samples = 300;
  let below = 0;
  for (let i = 0; i < samples; i++) {
    const at = ((durationSec - (endSec - startSec)) * (i + 0.5)) / samples;
    const other = replayed(slices, at, at + endSec - startSec);
    below += other < value ? 1 : other === value ? 0.5 : 0;
  }
  return below / samples;
}

const recordings = readdirSync(manifests).filter((name) => name.includes('_auto_')).flatMap((name) => {
  const id = /youtube_(.{11})_/.exec(name)?.[1];
  const file = id && join(graphs, `${id}.json`);
  if (!file || !existsSync(file)) return [];
  const text = readFileSync(file, 'utf8').trim();
  if (!text) return [];
  const manifest = parseTranscript(JSON.parse(readFileSync(join(manifests, name), 'utf8')));
  const replay = replaySlices(JSON.parse(text.replace(/:NA\b/g, ':null')).heatmap, 0, manifest.durationSec);
  // Segment analyses keep recording seconds, so a graph always starts at the recording's own zero.
  return replay.length && manifest.durationSec >= MIN_SEC ? [{ id: id!, manifest, replay }] : [];
});

const rows = weights.map((weight) => {
  const perRecording = recordings.map(({ manifest, replay }) => {
    const bare = { ...manifest, highlights: [] };
    const clips = selectHighlights(bare, () => 100, undefined, undefined, viewerInterest({ replay }, weight));
    const place = (clip: { startSec: number; endSec: number }) => percentile(replay, manifest.durationSec, clip.startSec, clip.endSec);
    const best = [...clips].sort((a, b) => b.rank - a.rank).slice(0, 3);
    return { clips, manifest, all: average(clips.map(place)), top3: average(best.map(place)) };
  });
  const clips = perRecording.flatMap(({ clips: own, manifest }) => own.map((clip) => ({ clip, manifest })));
  const share = (test: (c: (typeof clips)[number]) => boolean) => `${(100 * clips.filter(test).length / Math.max(1, clips.length)).toFixed(1)}%`;
  const spoken = (c: (typeof clips)[number]) => c.clip.cues.map((cue) => cue.text).join(' ');
  const lengths = clips.map(({ clip }) => clip.endSec - clip.startSec).sort((a, b) => a - b);
  return {
    weight, clips: clips.length, replayAll: +average(perRecording.map((r) => r.all)).toFixed(3), replayTop3: +average(perRecording.map((r) => r.top3)).toFixed(3),
    recordingsAboveRandom: `${perRecording.filter((r) => r.all > 0.5).length}/${perRecording.length}`,
    medianSec: Math.round(lengths[lengths.length >> 1] ?? 0),
    opensMid: share((c) => opensDependent(spoken(c))), endsMid: share((c) => !SENTENCE_END.test(spoken(c).trim())),
    flowBelow70: share((c) => (flowCheck(c.manifest.cues, c.clip.startSec, c.clip.endSec)?.score ?? 100) < 70),
    hook: +average(clips.map((c) => hookStrength(spoken(c)))).toFixed(3),
  };
});
console.log(`${recordings.length} recordings, ${(recordings.reduce((s, r) => s + r.manifest.durationSec, 0) / 3600).toFixed(1)} h`);
console.table(rows);
