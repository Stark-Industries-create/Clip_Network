import { describe, expect, it } from 'vitest';
import { planTranscriptionWindows } from '../engines/editing/recording-analysis.js';
import { generateCandidates, priorScore } from '../engines/discovery/candidates.js';
import { signalReaction } from '../engines/discovery/cascade.js';
import { formatTranscriptLines } from '../integrations/llm-highlights.js';

const cue = (startSec: number, endSec: number, text: string) => ({ startSec, endSec, text });

describe('viewer clips in the analysis', () => {
  it('moves a clipped window to the front of the transcription plan and keeps it from being skipped', () => {
    const silences = [{ startSec: 0, endSec: 1200 }];
    const base = { durationSec: 1200, windowSec: 120, silences, peaks: [], replayPeaks: [], share: 0.2 };
    const without = planTranscriptionWindows(base);
    const withClips = planTranscriptionWindows({ ...base, clipPeaks: [845] });
    expect(without.skipped).toContain(7);
    expect(withClips.skipped).not.toContain(7);
    expect(withClips.first[0]).toBe(7);
  });

  it('is unchanged without viewer clips', () => {
    const input = { durationSec: 3600, windowSec: 120, silences: [], peaks: [300, 900], replayPeaks: [1500], chatPeaks: [2000] };
    expect(planTranscriptionWindows({ ...input, clipPeaks: [] })).toEqual(planTranscriptionWindows(input));
  });

  it('raises the prior of a candidate viewers clipped, beyond the machine-signal cap', () => {
    const band = { minSec: 15, targetSec: 30, maxSec: 60 };
    const capped = { loud: 3, replayed: 2, reactions: 2, chat: 2 };
    const text = 'We tried it three times and on the last try it finally worked.';
    expect(priorScore(text, 30, { ...capped, clipped: 1 }, band)).toBeGreaterThan(priorScore(text, 30, capped, band));
    expect(signalReaction({ loud: 0, replayed: 0, reactions: 0, chat: 0, clipped: 1 })).toBe(40);
    expect(signalReaction({ loud: 0, replayed: 0, reactions: 0, chat: 0 })).toBe(0);
  });

  it('proposes a window around each clipped moment, counted in its signals', () => {
    const cues = Array.from({ length: 60 }, (_, i) => cue(i * 4, i * 4 + 4, `Sentence ${i} says something about the match.`));
    const segments = [{ firstCue: 0, lastCue: 59, startSec: 0, endSec: 240 }];
    const clipped = generateCandidates(cues, segments, { clipped: [150] }, { band: { minSec: 15, targetSec: 30, maxSec: 60 }, durationSec: 240 });
    const around = clipped.filter((c) => c.startSec <= 150 && c.endSec >= 148);
    expect(around.length).toBeGreaterThan(0);
    expect(around.some((c) => (c.signals.clipped ?? 0) >= 1)).toBe(true);
    const plain = generateCandidates(cues, segments, {}, { band: { minSec: 15, targetSec: 30, maxSec: 60 }, durationSec: 240 });
    expect(plain.every((c) => c.signals.clipped === undefined)).toBe(true);
  });

  it('marks clipped moments for the ranking model', () => {
    const cues = [cue(0, 5, 'First line.'), cue(5, 10, 'Second line.'), cue(10, 15, 'Third line.')];
    const text = formatTranscriptLines(cues, 0, 3, { clipped: [6] });
    expect(text).toContain('>> VIEWERS CLIPPED THIS');
    expect(text.indexOf('VIEWERS CLIPPED THIS')).toBeLessThan(text.indexOf('L2'));
  });
});

describe('toPartSeconds', () => {
  it('moves recording-second peaks into the analysed part and drops those outside it', async () => {
    const { toPartSeconds } = await import('../engines/editing/recording-analysis.js');
    expect(toPartSeconds([300, 2000, 2400, 2500], 1800, 600)).toEqual([200, 600]);
    expect(toPartSeconds([300, 2000], 0, 3600)).toEqual([300, 2000]);
    expect(toPartSeconds(undefined, 0, 3600)).toEqual([]);
  });
});
