import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LONG_RECORDING_GATE_SEC, LONG_RECORDING_SHARE, orderedCues, planTranscriptionWindows, savedWindows, transcriptionBudget, transcriptionRouteFor,
} from '../engines/editing/recording-analysis.js';
import { parseDetectedLanguage, scanThreadBudget, usableCores, whisperProcessPlan } from '../engines/editing/speech-timing.js';
import { runPool } from '../services/run-pool.js';

const env = { ...process.env };
afterEach(() => { process.env = { ...env }; });

describe('fast recording scan', () => {
  it('runs at most the limit at once and keeps results in input order', async () => {
    let running = 0;
    let most = 0;
    const results = await runPool([30, 5, 20, 1, 10], 2, async (ms, index) => {
      running++;
      most = Math.max(most, running);
      await new Promise(resolve => setTimeout(resolve, ms));
      running--;
      return index * 10;
    });
    expect(results).toEqual([0, 10, 20, 30, 40]);
    expect(most).toBe(2);
  });

  it('stops starting work after a failure and throws it once the running tasks settle', async () => {
    const started: number[] = [];
    await expect(runPool([1, 2, 3, 4, 5], 2, async (n) => {
      started.push(n);
      await new Promise(resolve => setTimeout(resolve, 5));
      if (n === 2) throw new Error('window 2 failed');
      return n;
    })).rejects.toThrow('window 2 failed');
    expect(started.length).toBeLessThan(5);
  });

  it('splits the whisper threads into small parallel processes', () => {
    delete process.env['WHISPER_THREADS_PER_PROCESS'];
    expect(whisperProcessPlan(4)).toEqual({ processes: 2, threads: 2 });
    expect(whisperProcessPlan(8)).toEqual({ processes: 4, threads: 2 });
    expect(whisperProcessPlan(1)).toEqual({ processes: 1, threads: 1 });
    expect(whisperProcessPlan(3)).toEqual({ processes: 1, threads: 3 });
    process.env['WHISPER_THREADS_PER_PROCESS'] = '4';
    expect(whisperProcessPlan(8)).toEqual({ processes: 2, threads: 4 });
    process.env['WHISPER_THREADS_PER_PROCESS'] = 'many';
    expect(whisperProcessPlan(8)).toEqual({ processes: 4, threads: 2 });
  });

  it('reads the container CPU quota instead of the host core count', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpu-max-'));
    try {
      await writeFile(join(dir, 'limited'), '200000 100000\n');
      await writeFile(join(dir, 'unlimited'), 'max 100000\n');
      expect(usableCores(join(dir, 'limited'))).toBe(Math.min(2, availableParallelism()));
      expect(usableCores(join(dir, 'unlimited'))).toBe(availableParallelism());
      expect(usableCores(join(dir, 'missing'))).toBe(availableParallelism());
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('reads the language whisper detected, only when it is sure enough', () => {
    expect(parseDetectedLanguage('whisper_full_with_state: auto-detected language: en (p = 0.962113)')).toBe('en');
    expect(parseDetectedLanguage('whisper_full_with_state: auto-detected language: ne (p = 0.512000)')).toBe('ne');
    expect(parseDetectedLanguage('whisper_full_with_state: auto-detected language: nn (p = 0.210000)')).toBeNull();
    expect(parseDetectedLanguage('nothing here')).toBeNull();
  });

  it('skips near-silent windows and puts the most promising ones first', () => {
    // Four 120 s windows: 1 is silent, 2 has a loud moment, 3 is half silence with a most-replayed point.
    const plan = planTranscriptionWindows({
      durationSec: 480, windowSec: 120,
      silences: [{ startSec: 125, endSec: 235 }, { startSec: 360, endSec: 420 }],
      peaks: [250], replayPeaks: [400],
    });
    expect(plan.skipped).toEqual([1]);
    expect(plan.first).toEqual([3, 2, 0]);
    expect(plan.later).toEqual([]);
    expect(plan.speech).toEqual([1, 0.08, 1, 0.5]);
  });

  it('keeps a silent window that holds a loud moment', () => {
    const plan = planTranscriptionWindows({
      durationSec: 240, windowSec: 120, silences: [{ startSec: 0, endSec: 120 }], peaks: [60], replayPeaks: [],
    });
    expect(plan.skipped).toEqual([]);
    expect(plan.first).toContain(0);
  });

  it('with a partial share transcribes the best windows and their neighbours first', () => {
    const plan = planTranscriptionWindows({
      durationSec: 1200, windowSec: 120, silences: [], peaks: [610, 620, 630, 640], replayPeaks: [], share: 0.1,
    });
    expect(plan.first.sort((a, b) => a - b)).toEqual([4, 5, 6]);
    expect(plan.later.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 7, 8, 9]);
  });

  it('routes transcription by plan: hosted Whisper for paid plans, local whisper for Free', () => {
    const both = { hosted: true, local: true };
    expect(transcriptionRouteFor('FREE', both)).toBe('LOCAL');
    expect(transcriptionRouteFor(undefined, both)).toBe('LOCAL');
    expect(transcriptionRouteFor('STARTER', both)).toBe('HOSTED');
    expect(transcriptionRouteFor('PRO', both)).toBe('HOSTED');
    expect(transcriptionRouteFor('ENTERPRISE', both)).toBe('HOSTED');
    // Free falls back to the hosted API only when this worker has no local whisper; paid plans need it configured.
    expect(transcriptionRouteFor('FREE', { hosted: true, local: false })).toBe('HOSTED');
    expect(transcriptionRouteFor('PRO', { hosted: false, local: true })).toBe('LOCAL');
    // A Free workspace's first video (fast-first-video.ts), when there is a hosted service to use.
    expect(transcriptionRouteFor('FREE', both, true)).toBe('HOSTED');
    expect(transcriptionRouteFor('FREE', { hosted: false, local: true }, true)).toBe('LOCAL');
  });

  it('gates recordings over 90 minutes without captions to their strongest windows', () => {
    expect(LONG_RECORDING_GATE_SEC).toBe(5400);
    expect(transcriptionBudget(5400, false, 1)).toEqual({ gated: false, share: 1, budget: undefined });
    expect(transcriptionBudget(5401, true, 1)).toEqual({ gated: false, share: 1, budget: undefined });
    expect(transcriptionBudget(4 * 3600, false, 1)).toEqual({ gated: true, share: LONG_RECORDING_SHARE, budget: LONG_RECORDING_SHARE });
    // A lower configured share stays lower.
    expect(transcriptionBudget(4 * 3600, false, 0.2).share).toBe(0.2);
  });

  it('picks about 35-40 % of a long recording, led by loud, most-replayed and chat-burst windows', () => {
    // Three hours in 120 s windows (90), all with speech; signals in windows 10, 40 and 70.
    const durationSec = 3 * 3600;
    const budget = transcriptionBudget(durationSec, false, 1);
    const plan = planTranscriptionWindows({
      durationSec, windowSec: 120, silences: [],
      peaks: [10 * 120 + 5, 10 * 120 + 30, 10 * 120 + 60], replayPeaks: [40 * 120 + 10], chatPeaks: [70 * 120 + 50, 70 * 120 + 51],
      share: budget.share, ...(budget.budget !== undefined ? { budget: budget.budget } : {}),
    });
    const total = plan.first.length + plan.later.length;
    expect(total).toBe(90);
    const fraction = plan.first.length / total;
    expect(fraction).toBeGreaterThanOrEqual(0.35);
    expect(fraction).toBeLessThanOrEqual(0.4);
    // The strongest windows come first and are always inside the budget.
    expect(plan.first.slice(0, 3).sort((a, b) => a - b)).toEqual([10, 40, 70]);
    expect(plan.first).toEqual(expect.arrayContaining([9, 11, 39, 41, 69, 71]));
  });

  it('keeps a quiet window with a chat burst', () => {
    const plan = planTranscriptionWindows({
      durationSec: 240, windowSec: 120, silences: [{ startSec: 0, endSec: 120 }], peaks: [], replayPeaks: [], chatPeaks: [30],
    });
    expect(plan.skipped).toEqual([]);
  });

  it('resumes from saved windows in the new and the old progress format', () => {
    expect([...savedWindows({ durationSec: 600, windowSec: 120, done: [0, 3, 4] }, 600, 120)]).toEqual([0, 3, 4]);
    expect([...savedWindows({ durationSec: 600, windowSec: 120, nextWindow: 2 }, 600, 120)]).toEqual([0, 1]);
    expect([...savedWindows({ durationSec: 600, nextWindow: 2 }, 600, 120)]).toEqual([0, 1]);
    expect(savedWindows({ durationSec: 600, windowSec: 600, done: [0] }, 600, 120).size).toBe(0);
    expect(savedWindows({ durationSec: 590, windowSec: 120, done: [0] }, 600, 120).size).toBe(0);
    expect(savedWindows(null, 600, 120).size).toBe(0);
  });
  it('repairs saved lines that overlap or run past the recording, so the clip step accepts them', () => {
    const cues = orderedCues([
      { startSec: 10, endSec: 12, text: 'second', words: [{ startSec: 10, endSec: 12, text: 'second' }] },
      { startSec: 8, endSec: 10.5, text: 'first' },
      { startSec: 11.9, endSec: 11.95, text: 'swallowed' },
      { startSec: 59, endSec: 61, text: 'tail' },
      { startSec: 20, endSec: 21, text: '  ' },
    ], 60);
    expect(cues.map(c => [c.text, c.startSec, c.endSec])).toEqual([['first', 8, 10.5], ['second', 10.5, 12], ['tail', 59, 60]]);
    expect(cues[1]!.words).toEqual([{ startSec: 10.5, endSec: 12, text: 'second' }]);
  });
});

describe('Scan thread budget', () => {
  it('leaves two cores for the render beside it when the worker runs two jobs, never going below two threads', () => {
    const saved = process.env['WHISPER_SCAN_THREADS'];
    delete process.env['WHISPER_SCAN_THREADS'];
    try {
      expect(scanThreadBudget(3, 2)).toBe(2);
      expect(scanThreadBudget(4, 2)).toBe(2);
      expect(scanThreadBudget(8, 2)).toBe(6);
      expect(scanThreadBudget(1, 2)).toBe(1);
      // A worker running one job at a time keeps every core.
      expect(scanThreadBudget(3, 1)).toBe(3);
    } finally {
      if (saved !== undefined) process.env['WHISPER_SCAN_THREADS'] = saved;
    }
  });
});
