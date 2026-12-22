/**
 * What viewers of the recording itself did, as a reason to pick a moment: the stretches they played again (YouTube's
 * replay graph) and the points where they reacted (chat bursts, clips they made).
 *
 * Text rules alone do not find these. On 13 public recordings the rules' picks sat at the 52nd percentile of the replay
 * graph, where random picks sit at the 50th (scripts/replay-eval.ts), so real viewer behaviour counts for more than
 * any single wording rule when it exists.
 */

/** One slice of the replay graph: `value` runs from 0 to 1, 1 being the most replayed slice. */
export interface ReplaySlice { startSec: number; endSec: number; value: number }

/** Most a moment gains (or, for stretches viewers skip, loses) in rank. A clean opening and ending together are worth 14. */
export const VIEWER_INTEREST_WEIGHT = 24;
/** Chat answers a moment after it happened, so a burst this long after a clip's end still belongs to it. */
const REACTION_LAG_SEC = 12;
/** A graph whose busy slices barely stand out from its middle says nothing about where to clip. */
const FLAT_SPREAD = 0.05;
const MAX_SLICES = 1000;

/**
 * The replay graph from the platform's metadata, moved to the analysed part's seconds. The first slice repeats the second:
 * almost every video starts there, so it reads as replayed on most recordings whatever is said in it.
 */
export function replaySlices(heatmap: unknown, offsetSec: number, durationSec: number): ReplaySlice[] {
  if (!Array.isArray(heatmap) || heatmap.length < 10 || heatmap.length > MAX_SLICES) return [];
  const slices = heatmap.map((raw: { start_time?: unknown; end_time?: unknown; value?: unknown } | null) =>
    ({ startSec: Number(raw?.start_time), endSec: Number(raw?.end_time), value: Number(raw?.value) }));
  if (slices.some((s) => !Number.isFinite(s.startSec) || !Number.isFinite(s.endSec) || !Number.isFinite(s.value) || s.endSec <= s.startSec)) return [];
  slices[0]!.value = slices[1]!.value;
  return slices.map((s) => ({
    startSec: Math.max(0, s.startSec - offsetSec), endSec: Math.min(durationSec, s.endSec - offsetSec), value: Math.min(1, Math.max(0, s.value)),
  })).filter((s) => s.endSec > s.startSec);
}

/** Whether a stored replay graph can be used: ordered slices inside the recording. */
export function validReplay(value: unknown, durationSec: number): value is ReplaySlice[] {
  return Array.isArray(value) && value.length <= MAX_SLICES && value.every((s: ReplaySlice | null, i) => !!s &&
    Number.isFinite(s.startSec) && Number.isFinite(s.endSec) && Number.isFinite(s.value) && s.startSec >= 0 && s.endSec > s.startSec &&
    s.endSec <= durationSec + 1 && s.value >= 0 && s.value <= 1 && (i === 0 || s.startSec >= (value as ReplaySlice[])[i - 1]!.startSec));
}

export interface ViewerSignals { replay?: readonly ReplaySlice[] | undefined; reactions?: readonly number[] | undefined }

/**
 * How much rank a stretch earns from viewers: from -weight (the part everyone skips) to +weight. Slices count by their
 * place among the recording's own slices, so one huge peak does not flatten the rest. Zero when nothing is known.
 */
export function viewerInterest(signals: ViewerSignals, weight = VIEWER_INTEREST_WEIGHT): (startSec: number, endSec: number) => number {
  const slices = signals.replay ?? [];
  const reactions = [...(signals.reactions ?? [])].sort((a, b) => a - b);
  const sorted = slices.map((s) => s.value).sort((a, b) => a - b);
  const usable = sorted.length >= 10 && sorted[Math.floor(sorted.length * 0.97)]! - sorted[Math.floor(sorted.length / 2)]! >= FLAT_SPREAD;
  if (!usable && !reactions.length) return () => 0;
  const place = usable ? slices.map((s) => {
    const below = sorted.findIndex((v) => v >= s.value);
    const equal = sorted.lastIndexOf(s.value) - below + 1;
    return (below + equal / 2) / sorted.length;
  }) : [];
  return (startSec, endSec) => {
    let sum = 0;
    let covered = 0;
    if (usable) {
      let low = 0;
      let high = slices.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (slices[mid]!.endSec > startSec) high = mid;
        else low = mid + 1;
      }
      for (let i = low; i < slices.length && slices[i]!.startSec < endSec; i++) {
        const shared = Math.min(endSec, slices[i]!.endSec) - Math.max(startSec, slices[i]!.startSec);
        if (shared <= 0) continue;
        sum += shared * place[i]!;
        covered += shared;
      }
    }
    const replayed = covered ? weight * (2 * (sum / covered) - 1) : 0;
    // A reaction is reason enough by itself; without one, a stretch viewers skip keeps its minus.
    return reactions.some((t) => t >= startSec && t <= endSec + REACTION_LAG_SEC) ? weight : replayed;
  };
}
