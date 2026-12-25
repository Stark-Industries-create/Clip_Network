/**
 * A quick first pass over long recordings without captions, so the first clips are ready in minutes instead of
 * after the whole recording is transcribed.
 *
 * Transcribing is most of an analysis (42 of 56 s on a 21-minute Twitch replay; about 16 minutes for 8 hours on
 * 8 vCPU). The first pass transcribes only the windows the audio signals rank highest (loud moments, most
 * replayed, most speech) and their neighbours, picks the best moments inside those stretches by the rules, and
 * makes their clips at once. The recording then goes back in the queue: the worker renders the new clips before
 * it starts another analysis, and the second pass resumes from the saved windows, transcribes the rest, ranks the
 * whole recording and adds clips that do not overlap the first ones.
 */

/** Windows ranked highest by signals that the first pass transcribes (each with its neighbours). */
export function firstPassTopWindows(processes: number) {
  return Math.max(2, Math.ceil(Math.max(1, processes) / 2));
}

/**
 * The windows a first pass transcribes: the `top` best ranked (`ranked` is best first) and their eligible neighbours,
 * best first; the rest wait for the second pass. Pure.
 */
export function firstPassWindows(ranked: readonly number[], top: number): { first: number[]; later: number[] } {
  const eligible = new Set(ranked);
  const chosen = new Set(ranked.slice(0, Math.max(0, top)));
  for (const index of [...chosen]) for (const neighbour of [index - 1, index + 1]) if (eligible.has(neighbour)) chosen.add(neighbour);
  return { first: ranked.filter((i) => chosen.has(i)), later: ranked.filter((i) => !chosen.has(i)) };
}

/**
 * Whether a first pass is worth it: the whole scan takes four or more rounds of the parallel whisper processes
 * (otherwise it finishes soon anyway). Pure.
 */
export function firstPassWorthIt(eligibleWindows: number, processes: number) {
  return eligibleWindows / Math.max(1, processes) >= 4;
}

/** Consecutive runs of window indices, in order: `[3, 4, 9, 5]` gives `[[3, 4, 5], [9]]`. Pure. */
export function contiguousRuns(indices: readonly number[]): number[][] {
  const sorted = [...new Set(indices)].sort((a, b) => a - b);
  const runs: number[][] = [];
  for (const index of sorted) {
    const last = runs.at(-1);
    if (last && last.at(-1) === index - 1) last.push(index);
    else runs.push([index]);
  }
  return runs;
}

/**
 * How many moments a first pass refines on a recording that needs no whisper scan (captions or hosted transcription).
 * There, refining the strongest moments with whisper is about 95 % of the analysis (a 15-minute talk: 3 moments, about
 * 7 of 8 minutes), and the first clip waited for all of them. A first pass refines the strongest one only, so its clip
 * is made at once; the second pass refines the rest (reusing this one, see refinedCacheName) and adds their clips.
 * Only when it saves at least two refines: otherwise the second pass costs more than it saves. Pure.
 */
export function captionFirstPassRefines(fullRefines: number, firstPass: boolean) {
  return firstPass && fullRefines >= 3 ? 1 : null;
}

/**
 * The most moments one analysis refines with this server's own whisper. A long stream on a paid plan had room for dozens
 * of clips and refined every one, which took over two hours while everyone else's recording waited behind it.
 */
export const MAX_LOCAL_REFINES = 12;

/**
 * How many moments an analysis refines with whisper: one more than the clips the recording will get. That is the
 * recording's clip slots, or `clipsMade` when the plan makes fewer on its own (Free: 3; null for no cap). A 68-minute
 * talk refined 14 moments for 3 clips, and refining was 92 % of its 18.5 minutes of analysis. Every other moment is
 * still found and offered; it keeps the edges its captions gave it, as moments past the slots always did. `most` is the ceiling
 * (MAX_LOCAL_REFINES), or null where a hosted service does the work. Pure.
 */
export function refinesNeeded(candidates: number, slots: number, clipsMade: number | null, most: number | null = MAX_LOCAL_REFINES) {
  return Math.min(candidates, Math.min(slots, clipsMade ?? slots) + 1, most ?? Infinity);
}

/** Where a refined moment's precise words are kept between passes: by its audio span and the model that heard it. Pure. */
export function refinedCacheName(fromSec: number, toSec: number, model: string) {
  return `refined/${Math.round(fromSec * 1000)}-${Math.round(toSec * 1000)}-${model.replace(/[^\w.-]/g, '_')}.json`;
}

/** How many clips the first pass makes: enough to watch at once, few enough to leave the choice to the full ranking. */
export const FIRST_PASS_CLIPS = 2;

/**
 * The best `limit` picks, one per stretch, from `pickIn(fromSec, toSec)` (the rules on that stretch's lines only, so a
 * moment never spans audio that was not transcribed). Picks that overlap a better one are dropped. Pure.
 */
export function bestPerStretch<H extends { startSec: number; endSec: number; rank: number }>(
  runs: readonly number[][], windowSec: number, durationSec: number,
  pickIn: (fromSec: number, toSec: number) => H | null | undefined, limit = FIRST_PASS_CLIPS,
): H[] {
  const picks = runs.map((run) => pickIn(run[0]! * windowSec, Math.min(durationSec, (run.at(-1)! + 1) * windowSec)))
    .filter((pick): pick is H => !!pick)
    .sort((a, b) => b.rank - a.rank || a.startSec - b.startSec);
  const chosen: H[] = [];
  for (const pick of picks) {
    if (chosen.length >= limit) break;
    if (chosen.some((other) => pick.startSec < other.endSec && other.startSec < pick.endSec)) continue;
    chosen.push(pick);
  }
  return chosen;
}

/**
 * The moments of the full analysis that do not overlap a clip the first pass already made. A moment with exactly
 * the range of a made clip stays: its clip ID is the same, so it is linked, not made again. Pure.
 */
export function withoutMadeOverlaps<H extends { startSec: number; endSec: number }>(
  highlights: readonly H[], made: readonly { startSec: number; endSec: number }[],
): H[] {
  return highlights.filter((highlight) => !made.some((clip) =>
    highlight.startSec < clip.endSec && clip.startSec < highlight.endSec
    && !(highlight.startSec === clip.startSec && highlight.endSec === clip.endSec)));
}
