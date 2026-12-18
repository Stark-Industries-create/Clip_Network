import { describe, expect, it } from 'vitest';
import { clipWindow } from '../engines/editing/source-automation.js';

const H = 3600;

describe('clipWindow', () => {
  it('starts at the beginning when no chat bursts were captured', () => {
    expect(clipWindow(5 * H, 2 * H)).toEqual({ startSec: 0, endSec: 2 * H });
  });

  it('moves to where the chat bursts are', () => {
    const peaks = [10, 3.1 * H, 3.3 * H, 3.6 * H, 4.2 * H];
    const window = clipWindow(5 * H, 2 * H, peaks)!;
    expect(window.endSec - window.startSec).toBe(2 * H);
    const inside = peaks.filter((p) => p >= window.startSec && p < window.endSec).length;
    expect(inside).toBe(4);
    expect(window.endSec).toBeLessThanOrEqual(5 * H);
  });

  it('never runs past the end of the recording', () => {
    const window = clipWindow(3 * H, 2 * H, [2.95 * H])!;
    expect(window.endSec).toBeLessThanOrEqual(3 * H);
    expect(window.startSec).toBeGreaterThanOrEqual(0);
  });

  it('gives nothing when the window is under 10 minutes', () => {
    expect(clipWindow(5 * H, 300)).toBeNull();
  });
});
