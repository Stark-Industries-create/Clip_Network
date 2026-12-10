/**
 * Live clipping windows (docs/LIVE_CLIPPING_PLAN.md). Pure: no database, no network.
 *
 * A broadcast that is still live is analysed in windows on a fixed grid of stream time: window i covers
 * [i x step, i x step + windowSec), where step = windowSec - overlapSec. A fixed grid means every workspace watching
 * the same channel asks for the same windows, so one shared analysis serves all of them. A window is analysed once
 * its end is at least edgeLagSec behind the live edge. Windows that start before the oldest second the stream's DVR
 * still serves are LOST: the final pass on the replay covers them.
 *
 * Neighbouring windows overlap, so a moment near an edge is seen whole by one of them. Each moment has exactly one
 * owning window (momentOwner): the one whose owned stretch holds the moment's start. Window i owns
 * [i x step + overlap / 2, (i + 1) x step + overlap / 2), and window 0 owns from 0. With the overlap at least twice
 * the longest clip, a moment owned by a window also ends inside it.
 */

export interface LiveClippingConfig {
  /** LIVE_CLIPPING=youtube turns it on (YouTube only); anything else, or unset, is off. */
  enabled: boolean;
  /** Length of one window (LIVE_WINDOW_SEC, 300-3600, default 1200). */
  windowSec: number;
  /** Overlap of neighbouring windows (LIVE_OVERLAP_SEC, 60-600 and under half a window, default 120). */
  overlapSec: number;
  /** How far behind the live edge a window must end before it is analysed (LIVE_EDGE_LAG_SEC, 0-600, default 90). */
  edgeLagSec: number;
}

const DEFAULTS = { windowSec: 1200, overlapSec: 120, edgeLagSec: 90 } as const;

function intSetting(raw: string | undefined, min: number, max: number, fallback: number) {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

/** The live clipping settings, with out-of-range values replaced by their defaults. */
export function liveClippingConfig(env: NodeJS.ProcessEnv = process.env): LiveClippingConfig {
  const windowSec = intSetting(env['LIVE_WINDOW_SEC'], 300, 3600, DEFAULTS.windowSec);
  const overlap = intSetting(env['LIVE_OVERLAP_SEC'], 60, 600, DEFAULTS.overlapSec);
  return {
    enabled: (env['LIVE_CLIPPING'] ?? '').trim().toLowerCase() === 'youtube',
    windowSec,
    // Under half a window, so every window still adds new material.
    overlapSec: overlap * 2 < windowSec ? overlap : DEFAULTS.overlapSec * 2 < windowSec ? DEFAULTS.overlapSec : Math.floor(windowSec / 4),
    edgeLagSec: intSetting(env['LIVE_EDGE_LAG_SEC'], 0, 600, DEFAULTS.edgeLagSec),
  };
}

/** Problems with the live clipping settings, for production-config validation (names of invalid settings). */
export function invalidLiveClippingSettings(env: NodeJS.ProcessEnv): string[] {
  const invalid: string[] = [];
  const mode = env['LIVE_CLIPPING']?.trim().toLowerCase();
  if (mode && !['off', 'youtube'].includes(mode)) invalid.push('LIVE_CLIPPING');
  const check = (name: string, min: number, max: number) => {
    const raw = env[name]?.trim();
    if (!raw) return;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) invalid.push(name);
  };
  check('LIVE_WINDOW_SEC', 300, 3600);
  check('LIVE_OVERLAP_SEC', 60, 600);
  check('LIVE_EDGE_LAG_SEC', 0, 600);
  const windowSec = Number(env['LIVE_WINDOW_SEC']?.trim() || DEFAULTS.windowSec);
  const overlapSec = Number(env['LIVE_OVERLAP_SEC']?.trim() || DEFAULTS.overlapSec);
  if (!invalid.includes('LIVE_OVERLAP_SEC') && !invalid.includes('LIVE_WINDOW_SEC') && Number.isFinite(windowSec) && overlapSec * 2 >= windowSec) invalid.push('LIVE_OVERLAP_SEC');
  return invalid;
}

export interface LiveWindowSpan { index: number; startSec: number; endSec: number }

/** Window `index` on the grid. */
export function liveWindowAt(index: number, config: Pick<LiveClippingConfig, 'windowSec' | 'overlapSec'>): LiveWindowSpan {
  const step = config.windowSec - config.overlapSec;
  return { index, startSec: index * step, endSec: index * step + config.windowSec };
}

export type LiveWindowStatus = 'PENDING' | 'RUNNING' | 'DONE' | 'FAILED' | 'LOST';

export type LiveWindowPlan =
  /** Analyse this window now. `lost`: earlier windows that left the DVR, to be marked LOST first. */
  | { kind: 'WINDOW'; window: LiveWindowSpan; lost: LiveWindowSpan[] }
  /** Nothing to do until the edge has moved on; `readyInSec` is when the next window will be ready. */
  | { kind: 'WAIT'; readyInSec: number; lost: LiveWindowSpan[] }
  /** The next window would pass the plan's longest recording: stop clipping this broadcast live. */
  | { kind: 'LIMIT'; lost: LiveWindowSpan[] };

/**
 * The next window to analyse. `windows` are the rows already stored for this broadcast (any status); the first
 * window not DONE, LOST or given up (FAILED with `attempts` at maxAttempts) is next. Windows that start before
 * `dvrStartSec` are LOST. `maxSec` is the plan's longest recording.
 */
export function planLiveWindows(input: {
  edgeSec: number;
  dvrStartSec: number;
  windows: readonly { index: number; status: string; attempts?: number }[];
  config: Pick<LiveClippingConfig, 'windowSec' | 'overlapSec' | 'edgeLagSec'>;
  maxSec?: number;
  maxAttempts?: number;
}): LiveWindowPlan {
  const { config } = input;
  const maxAttempts = input.maxAttempts ?? 3;
  const settled = new Set(input.windows.filter((row) => row.status === 'DONE' || row.status === 'LOST' ||
    (['FAILED', 'RUNNING'].includes(row.status) && (row.attempts ?? 0) >= maxAttempts)).map((row) => row.index));
  const lost: LiveWindowSpan[] = [];
  const readyEdge = input.edgeSec - config.edgeLagSec;
  for (let index = 0; ; index++) {
    if (settled.has(index)) continue;
    const window = liveWindowAt(index, config);
    if (input.maxSec !== undefined && window.endSec > input.maxSec) return { kind: 'LIMIT', lost };
    if (window.startSec < input.dvrStartSec) {
      // Out of the DVR, but it can only be marked lost once its end has passed too (it is behind the edge then).
      if (window.endSec <= readyEdge) { lost.push(window); continue; }
    }
    if (window.endSec <= readyEdge) return { kind: 'WINDOW', window, lost };
    return { kind: 'WAIT', readyInSec: Math.max(0, window.endSec - readyEdge), lost };
  }
}

/** The index of the window that owns a moment starting at `startSec` (see the file comment). */
export function momentOwner(startSec: number, config: Pick<LiveClippingConfig, 'windowSec' | 'overlapSec'>) {
  const step = config.windowSec - config.overlapSec;
  return Math.max(0, Math.floor((Math.max(0, startSec) - config.overlapSec / 2) / step));
}

/** The moments this window owns: each moment of the broadcast belongs to exactly one window. */
export function momentsOwnedBy<M extends { startSec: number }>(window: Pick<LiveWindowSpan, 'index'>, moments: readonly M[],
  config: Pick<LiveClippingConfig, 'windowSec' | 'overlapSec'>): M[] {
  return moments.filter((moment) => momentOwner(moment.startSec, config) === window.index);
}

/**
 * Seconds to charge for analysing a window: only stream time not charged before (`chargedUpToSec`, how far earlier
 * windows reached). Overlaps are never charged twice, so a broadcast's live windows together cost its covered length.
 */
export function chargeForWindow(window: Pick<LiveWindowSpan, 'startSec' | 'endSec'>, chargedUpToSec: number) {
  return Math.max(0, window.endSec - Math.max(window.startSec, chargedUpToSec));
}

/** What the final pass on the replay still charges once live windows were paid for. */
export function finalPassChargeSec(recordingSec: number, liveChargedSec: number) {
  return Math.max(0, recordingSec - Math.max(0, liveChargedSec));
}
