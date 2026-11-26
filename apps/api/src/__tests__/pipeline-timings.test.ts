import { afterEach, describe, expect, it, vi } from 'vitest';
import { stepTimer } from '../engines/editing/recording-analysis.js';
import { realtimeFactor } from '../engines/editing/source-automation.js';
import { jobSpeed } from '../services/admin-jobs.js';

afterEach(() => { vi.useRealTimers(); });

describe('pipeline timings', () => {
  it('charges the time since the previous step to each named step and adds repeats', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const timer = stepTimer(Date.now());
    vi.setSystemTime(1_250);
    timer.step('meta');
    vi.setSystemTime(4_250);
    timer.step('transcribe');
    vi.setSystemTime(4_300);
    timer.step('meta');
    expect(timer.steps).toEqual({ meta: 300, transcribe: 3_000 });
  });

  it('reports the real-time factor to one decimal and refuses empty measurements', () => {
    expect(realtimeFactor(1_200, 60_000)).toBe(20);
    expect(realtimeFactor(1_560, 123_456)).toBe(12.6);
    expect(realtimeFactor(0, 1_000)).toBeNull();
    expect(realtimeFactor(600, 0)).toBeNull();
  });

  it('shows recording speed for the admin job list only once something was measured', () => {
    const detectedAt = new Date('2026-11-26T10:00:00Z');
    expect(jobSpeed({ detectedAt, analysisMs: null, realtimeFactor: null, firstClipReadyAt: null, allClipsReadyAt: null })).toBeNull();
    expect(jobSpeed({
      detectedAt, analysisMs: 288_000, realtimeFactor: 12.5,
      firstClipReadyAt: new Date('2026-11-26T10:09:00Z'), allClipsReadyAt: new Date('2026-11-26T10:15:30Z'),
    })).toEqual({ realtimeFactor: 12.5, analysisMinutes: 4.8, firstClipMinutes: 9, allClipsMinutes: 15.5, firstClipAfterScanMinutes: null });
    expect(jobSpeed({
      detectedAt, analysisMs: 21_000, realtimeFactor: 73.5, analysisFinishedAt: new Date('2026-11-26T12:00:00Z'),
      firstClipReadyAt: new Date('2026-11-26T12:01:15Z'), allClipsReadyAt: new Date('2026-11-26T12:02:12Z'),
    })?.firstClipAfterScanMinutes).toBe(1.3);
  });
});
