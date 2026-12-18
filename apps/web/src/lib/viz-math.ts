/**
 * The arithmetic behind the small infographics (meters, split bars, sparklines and funnels), kept apart from React
 * so it can be tested on its own.
 */

/** A value as a share of `max`, clamped to 0..1; 0 when there is nothing to compare with. */
export function share(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return 0;
  return Math.min(1, Math.max(0, value / max));
}

/** Whole percent of a share, for labels ("42%"). */
export function percent(value: number, max: number): number {
  return Math.round(share(value, max) * 100);
}

/**
 * Widths for the parts of a split bar, in percent, summing to 100 when anything is above 0. A part above 0 never
 * drops under `minPercent`, so a small but real number stays visible; the bigger parts give up the room.
 */
export function splitWidths(values: readonly number[], minPercent = 2): number[] {
  const clean = values.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const total = clean.reduce((a, b) => a + b, 0);
  if (total <= 0) return clean.map(() => 0);
  const raw = clean.map((v) => (v / total) * 100);
  const lifted = raw.map((w) => (w > 0 ? Math.max(w, minPercent) : 0));
  const extra = lifted.reduce((a, b) => a + b, 0) - 100;
  if (extra <= 0) return lifted;
  // Take the extra back from the parts that were not lifted, in proportion to how far they are above the floor.
  const room = raw.reduce((sum, w) => sum + (w > minPercent ? w - minPercent : 0), 0);
  return lifted.map((w, i) => (room > 0 && raw[i]! > minPercent ? w - ((raw[i]! - minPercent) / room) * extra : w));
}

/**
 * An SVG path through `points`, scaled into a `width` x `height` box with `pad` around it. A flat or single-point
 * series draws a level line through the middle.
 */
export function sparkPath(points: readonly number[], width: number, height: number, pad = 2): string {
  const vals = points.filter((p) => Number.isFinite(p));
  if (!vals.length) return '';
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min;
  const innerW = width - pad * 2;
  const innerH = height - pad * 2;
  const step = vals.length > 1 ? innerW / (vals.length - 1) : 0;
  return vals.map((v, i) => {
    const x = vals.length > 1 ? pad + i * step : width / 2;
    const y = span === 0 ? height / 2 : pad + innerH - ((v - min) / span) * innerH;
    return `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(' ');
}

/**
 * Counts per day for the last `days` days, oldest first, from ISO times. Times outside the window are skipped.
 * `now` is passed in so the result does not depend on the clock.
 */
export function dailyCounts(times: readonly string[], days: number, now: Date): number[] {
  const out = new Array<number>(Math.max(0, days)).fill(0);
  const end = new Date(now);
  end.setHours(23, 59, 59, 999);
  const dayMs = 86_400_000;
  for (const time of times) {
    const at = new Date(time).getTime();
    if (!Number.isFinite(at)) continue;
    const back = Math.floor((end.getTime() - at) / dayMs);
    if (back < 0 || back >= days) continue;
    out[days - 1 - back]! += 1;
  }
  return out;
}

/** Each funnel step's share of the first step, so the bars shrink from left to right. */
export function funnelShares(values: readonly number[]): number[] {
  const first = values[0] ?? 0;
  return values.map((v) => share(v, first));
}
