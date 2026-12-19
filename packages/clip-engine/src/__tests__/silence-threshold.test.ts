import { describe, expect, it } from 'vitest';
import { adaptiveSilenceDb, parseRmsLevels, planJumpCuts, SILENCE_DB_RANGE, silencesFromLevels } from '../index.js';

/** Levels for a clip: `speech` dB while talking, `floor` dB in the pauses, 50 ms windows. */
function levels(pattern: readonly [seconds: number, talking: boolean][], speech: number, floor: number) {
  const out: number[] = [];
  let seed = 3;
  const jitter = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * 3; };
  for (const [seconds, talking] of pattern) {
    for (let i = 0; i < Math.round(seconds / 0.05); i++) out.push((talking ? speech : floor) + jitter());
  }
  return out;
}

const SPEECH_WITH_PAUSES: [number, boolean][] = [[4, true], [1, false], [5, true], [1.5, false], [4, true], [0.6, false], [3, true]];

describe('parseRmsLevels', () => {
  it('reads levels and treats -inf as digital silence', () => {
    const log = [
      '[Parsed_ametadata_5 @ 0x1] frame:0    pts:0       pts_time:0',
      '[Parsed_ametadata_5 @ 0x1] lavfi.astats.Overall.RMS_level=-23.41',
      '[Parsed_ametadata_5 @ 0x1] lavfi.astats.Overall.RMS_level=-inf',
      '[Parsed_ametadata_5 @ 0x1] lavfi.astats.Overall.RMS_level=-7',
    ].join('\n');
    expect(parseRmsLevels(log)).toEqual([-23.41, -120, -7]);
    expect(parseRmsLevels('')).toEqual([]);
  });
});

describe('adaptiveSilenceDb', () => {
  it('sits near -44 dB for a voice on a quiet mic', () => {
    const threshold = adaptiveSilenceDb(levels(SPEECH_WITH_PAUSES, -20, -60))!;
    expect(threshold).toBeGreaterThan(-48);
    expect(threshold).toBeLessThan(-40);
  });

  it('rises above the game audio a streamer talks over', () => {
    const threshold = adaptiveSilenceDb(levels(SPEECH_WITH_PAUSES, -14, -30))!;
    expect(threshold).toBeGreaterThan(-30);
    expect(threshold).toBeLessThanOrEqual(SILENCE_DB_RANGE.max);
  });

  it('gives up when speech and floor cannot be told apart, or there is too little audio', () => {
    expect(adaptiveSilenceDb(levels(SPEECH_WITH_PAUSES, -20, -26))).toBeNull();
    expect(adaptiveSilenceDb([-20, -60, -20])).toBeNull();
  });

  it('stays inside its range', () => {
    expect(adaptiveSilenceDb(levels(SPEECH_WITH_PAUSES, -5, -120))).toBe(SILENCE_DB_RANGE.min);
  });
});

describe('silencesFromLevels', () => {
  it('finds the pauses a fixed -35 dB misses under game audio', () => {
    const clip = levels(SPEECH_WITH_PAUSES, -14, -30);
    expect(silencesFromLevels(clip, -35, 0.5)).toEqual([]);
    const found = silencesFromLevels(clip, adaptiveSilenceDb(clip)!, 0.5);
    expect(found.map((s) => [s.startSec, s.endSec])).toEqual([[4, 5], [10, 11.5], [15.5, 16.1]]);
    // Those pauses become jump cuts.
    expect(planJumpCuts(found, clip.length * 0.05).length).toBeGreaterThan(1);
  });

  it('drops pauses shorter than the minimum and closes one still open at the end', () => {
    const clip = [...Array(10).fill(-20), ...Array(4).fill(-60), ...Array(10).fill(-20), ...Array(12).fill(-60)];
    expect(silencesFromLevels(clip, -40, 0.5)).toEqual([{ startSec: 1.2, endSec: 1.8 }]);
    expect(silencesFromLevels(clip, -40, 0.1)).toEqual([{ startSec: 0.5, endSec: 0.7 }, { startSec: 1.2, endSec: 1.8 }]);
    expect(silencesFromLevels(clip, -40, 0.5, 0.05, 1.7)).toEqual([{ startSec: 1.2, endSec: 1.7 }]);
  });
});
