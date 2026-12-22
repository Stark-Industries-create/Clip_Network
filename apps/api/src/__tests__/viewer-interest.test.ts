import { describe, expect, it } from 'vitest';
import type { TimedSpeechCue } from '@clip-network/clip-engine';
import { parseTranscript, selectHighlights } from '../engines/editing/source-automation.js';
import { shiftManifestToRecording } from '../engines/editing/recording-analysis.js';
import { replaySlices, validReplay, viewerInterest, VIEWER_INTEREST_WEIGHT, type ReplaySlice } from '../engines/editing/viewer-interest.js';

/** A graph of `count` slices, quiet everywhere except the slices in `busy`. */
const heatmap = (count: number, sliceSec: number, busy: Record<number, number> = {}) => Array.from({ length: count }, (_, i) => ({
  start_time: i * sliceSec, end_time: (i + 1) * sliceSec, value: busy[i] ?? 0.1 + (i % 7) * 0.01,
}));
const replayWith = (busy: number[], count = 100, sliceSec = 12): ReplaySlice[] =>
  replaySlices(heatmap(count, sliceSec, Object.fromEntries(busy.map((i) => [i, 1]))), 0, count * sliceSec);

describe('replaySlices', () => {
  it('evens out the first slice, which almost every viewer plays', () => {
    const slices = replaySlices(heatmap(20, 10, { 0: 1, 1: 0.2 }), 0, 200);
    expect(slices[0]!.value).toBe(0.2);
  });

  it('moves slices to the analysed part and drops what lies outside it', () => {
    const slices = replaySlices(heatmap(20, 10), 55, 50);
    expect(slices[0]).toMatchObject({ startSec: 0, endSec: 5 });
    expect(slices.at(-1)).toMatchObject({ startSec: 45, endSec: 50 });
    expect(validReplay(slices, 50)).toBe(true);
  });

  it('gives nothing for a missing, short or damaged graph', () => {
    expect(replaySlices(null, 0, 100)).toEqual([]);
    expect(replaySlices(heatmap(5, 10), 0, 50)).toEqual([]);
    expect(replaySlices([...heatmap(20, 10), { start_time: 'x' }], 0, 200)).toEqual([]);
    expect(replaySlices([...heatmap(20, 10), null], 0, 200)).toEqual([]);
  });
});

describe('viewerInterest', () => {
  it('is zero without signals, and for a graph too flat to say anything', () => {
    expect(viewerInterest({})(0, 30)).toBe(0);
    const flat = replaySlices(Array.from({ length: 50 }, (_, i) => ({ start_time: i * 10, end_time: i * 10 + 10, value: 0.5 })), 0, 500);
    expect(viewerInterest({ replay: flat })(100, 130)).toBe(0);
  });

  it('raises replayed stretches, lowers skipped ones, and stays within its weight', () => {
    const interest = viewerInterest({ replay: replayWith([50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61]) });
    expect(interest(51 * 12, 54 * 12)).toBeGreaterThan(VIEWER_INTEREST_WEIGHT * 0.7);
    expect(interest(7 * 12, 8 * 12)).toBeLessThan(0);
    for (let t = 0; t < 1170; t += 7) expect(Math.abs(interest(t, t + 30))).toBeLessThanOrEqual(VIEWER_INTEREST_WEIGHT);
  });

  it('counts a chat burst that lands shortly after the moment', () => {
    const interest = viewerInterest({ reactions: [140] });
    expect(interest(100, 130)).toBe(VIEWER_INTEREST_WEIGHT);
    expect(interest(100, 120)).toBe(0);
    expect(interest(150, 180)).toBe(0);
  });
});

describe('picking with viewer signals', () => {
  const nouns = ['harbour', 'engine', 'violin', 'glacier', 'market', 'lantern', 'orchard', 'signal', 'bakery', 'canyon', 'museum', 'anchor'];
  const cues: TimedSpeechCue[] = Array.from({ length: 200 }, (_, i) => ({
    startSec: i * 6, endSec: i * 6 + 5,
    text: `The ${nouns[i % 12]} near ${nouns[(i * 5 + 1) % 12]} number ${i} changed how ${nouns[(i * 7 + 2) % 12]} people worked.`,
  }));
  const manifest = { durationSec: 1200, cues };

  it('puts the best pick on the replayed stretch and makes no fewer clips', () => {
    const plain = selectHighlights(manifest, () => 100);
    const guided = selectHighlights({ ...manifest, replay: replayWith([70, 71, 72, 73]) }, () => 100);
    const best = [...guided].sort((a, b) => b.rank - a.rank)[0]!;
    expect(best.startSec).toBeLessThan(74 * 12);
    expect(best.endSec).toBeGreaterThan(70 * 12);
    expect(guided.length).toBeGreaterThanOrEqual(plain.length);
  });

  it('never makes a moment that fails compliance worth picking', () => {
    expect(selectHighlights({ ...manifest, replay: replayWith([70, 71, 72, 73]) }, () => 0)).toEqual([]);
  });

  it('survives storage, and a damaged signal is dropped instead of failing the recording', () => {
    const replay = replayWith([70]);
    expect(parseTranscript(JSON.parse(JSON.stringify({ ...manifest, replay, reactions: [30] })))).toMatchObject({ replay, reactions: [30] });
    const damaged = parseTranscript({ ...manifest, replay: [{ startSec: 5, endSec: 1, value: 9 }], reactions: [-4] });
    expect(damaged.replay).toBeUndefined();
    expect(damaged.reactions).toBeUndefined();
  });

  it('moves with a part of a recording', () => {
    const { manifest: moved } = shiftManifestToRecording({
      durationSec: 100, cues: [], beats: [], peaks: [], scenes: [], pauses: [], reactions: [10], replay: [{ startSec: 0, endSec: 12, value: 0.4 }],
    }, [], 600, 5000);
    expect(moved.reactions).toEqual([610]);
    expect(moved.replay).toEqual([{ startSec: 600, endSec: 612, value: 0.4 }]);
  });
});
