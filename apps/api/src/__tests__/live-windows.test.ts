import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  chargeForWindow, finalPassChargeSec, invalidLiveClippingSettings, liveClippingConfig, liveWindowAt, momentOwner, momentsOwnedBy,
  planLiveWindows, type LiveWindowSpan,
} from '../engines/editing/live-windows.js';

const RUNS = { numRuns: 300 };

/** Window settings as the env allows them: overlap under half a window. */
const settings = fc.integer({ min: 300, max: 3600 }).chain((windowSec) => fc.record({
  windowSec: fc.constant(windowSec),
  overlapSec: fc.integer({ min: 60, max: Math.min(600, Math.ceil(windowSec / 2) - 1) }),
  edgeLagSec: fc.integer({ min: 0, max: 600 }),
}));

/** Runs the planner the way the worker does while the live edge grows: every ready window is analysed in turn. */
function simulate(config: { windowSec: number; overlapSec: number; edgeLagSec: number }, edges: number[], dvrStartSec = 0) {
  const rows: { index: number; status: string }[] = [];
  const done: LiveWindowSpan[] = [];
  let chargedUpTo = 0;
  let charged = 0;
  for (const edgeSec of edges) {
    for (;;) {
      const plan = planLiveWindows({ edgeSec, dvrStartSec, windows: rows, config });
      for (const lost of plan.lost) {
        rows.push({ index: lost.index, status: 'LOST' });
        chargedUpTo = Math.max(chargedUpTo, lost.endSec);
      }
      if (plan.kind !== 'WINDOW') break;
      // Never ahead of the edge less its lag.
      expect(plan.window.endSec).toBeLessThanOrEqual(edgeSec - config.edgeLagSec);
      const charge = chargeForWindow(plan.window, chargedUpTo);
      charged += charge;
      chargedUpTo = Math.max(chargedUpTo, plan.window.endSec);
      rows.push({ index: plan.window.index, status: 'DONE' });
      done.push(plan.window);
    }
  }
  return { rows, done, charged };
}

describe('live windows', () => {
  it('cover the stream from the start with no gaps, overlap by the setting, and charge exactly the covered seconds', () => {
    fc.assert(fc.property(settings, fc.array(fc.integer({ min: 0, max: 4 * 3600 }), { minLength: 1, maxLength: 12 }), (config, raw) => {
      // The edge only grows.
      const edges = [...raw].sort((a, b) => a - b);
      const { done, charged } = simulate(config, edges);
      const finalEdge = edges.at(-1)!;
      done.forEach((window, i) => {
        expect(window.index).toBe(i);
        if (i === 0) expect(window.startSec).toBe(0);
        else {
          const previous = done[i - 1]!;
          // No gap, and the overlap is exactly the setting (never more).
          expect(window.startSec).toBeLessThanOrEqual(previous.endSec);
          expect(previous.endSec - window.startSec).toBe(config.overlapSec);
        }
      });
      const coveredTo = done.at(-1)?.endSec ?? 0;
      // Every window whose end is behind the edge less its lag was analysed: coverage trails by less than one step.
      const step = config.windowSec - config.overlapSec;
      if (finalEdge - config.edgeLagSec >= config.windowSec) expect(coveredTo).toBeGreaterThan(finalEdge - config.edgeLagSec - step);
      else expect(done).toHaveLength(0);
      // Overlaps are never charged twice: the total is the length covered.
      expect(charged).toBe(coveredTo);
    }), RUNS);
  });

  it('gives every moment exactly one owning window, which holds the whole moment', () => {
    fc.assert(fc.property(settings, fc.array(fc.double({ min: 0, max: 12 * 3600, noNaN: true }), { maxLength: 40 }),
      fc.integer({ min: 5, max: 60 }), (config, starts, lengthSec) => {
        const moments = starts.map((startSec) => ({ startSec, endSec: startSec + lengthSec }));
        const last = Math.max(0, ...moments.map((moment) => momentOwner(moment.startSec, config))) + 1;
        const windows = Array.from({ length: last + 1 }, (_, i) => liveWindowAt(i, config));
        for (const moment of moments) {
          const owners = windows.filter((window) => momentsOwnedBy(window, [moment], config).length === 1);
          expect(owners).toHaveLength(1);
          const owner = owners[0]!;
          expect(moment.startSec).toBeGreaterThanOrEqual(owner.startSec);
          // A moment no longer than half the overlap ends inside its owner.
          if (lengthSec <= config.overlapSec / 2) expect(moment.endSec).toBeLessThanOrEqual(owner.endSec + 1e-9);
        }
      }), RUNS);
  });

  it('marks windows that left the DVR as lost and analyses the first one still served', () => {
    const config = { windowSec: 1200, overlapSec: 120, edgeLagSec: 90 };
    const plan = planLiveWindows({ edgeSec: 4 * 3600, dvrStartSec: 3000, windows: [], config });
    expect(plan.lost.map((w) => w.index)).toEqual([0, 1, 2]);
    expect(plan.kind === 'WINDOW' && plan.window.index).toBe(3);
    expect(plan.kind === 'WINDOW' && plan.window.startSec).toBeGreaterThanOrEqual(3000);
    // Lost windows are charged nothing; the next window only its own new seconds.
    const coveredTo = Math.max(...plan.lost.map((w) => w.endSec));
    if (plan.kind === 'WINDOW') expect(chargeForWindow(plan.window, coveredTo)).toBe(plan.window.endSec - coveredTo);
  });

  it('waits for the edge, skips windows given up on, and stops at the plan limit', () => {
    const config = { windowSec: 1200, overlapSec: 120, edgeLagSec: 90 };
    expect(planLiveWindows({ edgeSec: 1000, dvrStartSec: 0, windows: [], config })).toEqual({ kind: 'WAIT', readyInSec: 290, lost: [] });
    const retried = planLiveWindows({ edgeSec: 5000, dvrStartSec: 0, windows: [{ index: 0, status: 'FAILED', attempts: 1 }], config });
    expect(retried.kind === 'WINDOW' && retried.window.index).toBe(0);
    const skipped = planLiveWindows({ edgeSec: 5000, dvrStartSec: 0, windows: [{ index: 0, status: 'FAILED', attempts: 3 }], config });
    expect(skipped.kind === 'WINDOW' && skipped.window.index).toBe(1);
    // A window whose runs keep dying (the worker never finishes it) is given up on too, not retried forever.
    const crashed = planLiveWindows({ edgeSec: 5000, dvrStartSec: 0, windows: [{ index: 0, status: 'RUNNING', attempts: 3 }], config });
    expect(crashed.kind === 'WINDOW' && crashed.window.index).toBe(1);
    expect(planLiveWindows({ edgeSec: 5000, dvrStartSec: 0, windows: [{ index: 0, status: 'DONE' }], config, maxSec: 2000 }).kind).toBe('LIMIT');
  });

  it('reads its settings, and production validation refuses bad ones', () => {
    expect(liveClippingConfig({})).toEqual({ enabled: false, windowSec: 1200, overlapSec: 120, edgeLagSec: 90 });
    expect(liveClippingConfig({ LIVE_CLIPPING: 'youtube', LIVE_WINDOW_SEC: '600', LIVE_OVERLAP_SEC: '400' }))
      .toMatchObject({ enabled: true, windowSec: 600, overlapSec: 120 });
    expect(invalidLiveClippingSettings({ LIVE_CLIPPING: 'off' })).toEqual([]);
    expect(invalidLiveClippingSettings({ LIVE_CLIPPING: 'twitch', LIVE_WINDOW_SEC: '10', LIVE_EDGE_LAG_SEC: 'x' }))
      .toEqual(['LIVE_CLIPPING', 'LIVE_WINDOW_SEC', 'LIVE_EDGE_LAG_SEC']);
    expect(invalidLiveClippingSettings({ LIVE_WINDOW_SEC: '600', LIVE_OVERLAP_SEC: '300' })).toEqual(['LIVE_OVERLAP_SEC']);
  });

  it('charges the final pass only what live windows did not pay for', () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 86400 }), fc.integer({ min: 0, max: 86400 }), (recordingSec, liveSec) => {
      const rest = finalPassChargeSec(recordingSec, liveSec);
      expect(rest).toBe(Math.max(0, recordingSec - liveSec));
      expect(rest + Math.min(liveSec, recordingSec)).toBe(recordingSec);
    }), RUNS);
  });
});
