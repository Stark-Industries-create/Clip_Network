import type { TimedSpeechCue } from '@clip-network/clip-engine';

/**
 * Long recordings are checked about an hour at a time.
 *
 * A five-hour stream held one analysis (and, for its workspace, the only one) until all of it was transcribed, so its
 * clips and everyone behind it waited for the whole stream. Now each part is an analysis of its own: its clips are made
 * and rendered, the recording goes back in the queue, and other people's recordings run in between. Each part is
 * charged when it is checked, so a stream longer than the hours left is clipped as far as they go.
 *
 * A moment that runs across the edge of two parts is cut there: the price of not waiting for the whole recording.
 */
export interface Span { startSec: number; endSec: number }

/** What was done of a recording: parts whose hours were charged, and parts that are finished. */
export interface RunParts { paid: Span[]; done: Span[] }

export const RUN_PART_SEC = 3600;
/** Up to here a recording is checked in one go: a second part of a few minutes is not worth its start-up. */
export const LONGEST_PART_SEC = RUN_PART_SEC * 1.5;
/** Shortest stretch worth offering as "the rest". */
export const MIN_REST_SEC = 600;

const spans = (value: unknown): Span[] => (Array.isArray(value) ? value.flatMap((item) => {
  const { startSec, endSec } = (item ?? {}) as Partial<Span>;
  return typeof startSec === 'number' && typeof endSec === 'number' && endSec > startSec ? [{ startSec, endSec }] : [];
}) : []);

export function parseRunParts(json: string | null | undefined): RunParts {
  try {
    const value = JSON.parse(json || '{}') as { paid?: unknown; done?: unknown };
    return { paid: spans(value.paid), done: spans(value.done) };
  } catch {
    return { paid: [], done: [] };
  }
}

/** The equal parts a stretch is checked in, on whole seconds. Pure. */
export function partsOf(range: Span): Span[] {
  const length = range.endSec - range.startSec;
  const count = length <= LONGEST_PART_SEC ? 1 : Math.round(length / RUN_PART_SEC);
  const edge = (i: number) => (i === count ? range.endSec : range.startSec + Math.floor((length * i) / count));
  return Array.from({ length: count }, (_, i) => ({ startSec: edge(i), endSec: edge(i + 1) }));
}

/** How much of `span` the other spans cover, in seconds. Overlaps between the others count once. Pure. */
export function coveredSec(span: Span, others: readonly Span[]) {
  let covered = 0;
  let at = span.startSec;
  for (const other of [...others].sort((a, b) => a.startSec - b.startSec)) {
    const from = Math.max(at, other.startSec);
    const to = Math.min(span.endSec, other.endSec);
    if (to > from) { covered += to - from; at = to; }
  }
  return covered;
}

/** Whether most of a part is in these spans. */
export const isIn = (part: Span, others: readonly Span[]) => coveredSec(part, others) >= (part.endSec - part.startSec) / 2;

/**
 * The part to check next, or null when all are done. One that was started (paid) comes first; then the one where
 * viewers reacted most (`peaks`, recording seconds), earliest on a tie. Pure.
 */
export function nextPart(parts: readonly Span[], state: RunParts, peaks: readonly number[] = []): Span | null {
  const started = state.paid.find((part) => !isIn(part, state.done));
  if (started) return started;
  const open = parts.filter((part) => !isIn(part, state.done));
  const reactions = (part: Span) => peaks.filter((peak) => peak >= part.startSec && peak < part.endSec).length;
  return open.reduce<Span | null>((best, part) => (!best || reactions(part) > reactions(best) ? part : best), null);
}

/** The stretches of a recording that nobody checked yet, long enough to be worth it. Pure. */
export function uncheckedStretches(durationSec: number, done: readonly Span[]): Span[] {
  const rest: Span[] = [];
  let at = 0;
  for (const span of [...done].sort((a, b) => a.startSec - b.startSec)) {
    if (span.startSec - at >= MIN_REST_SEC) rest.push({ startSec: at, endSec: span.startSec });
    at = Math.max(at, span.endSec);
  }
  if (durationSec - at >= MIN_REST_SEC) rest.push({ startSec: at, endSec: durationSec });
  return rest;
}

/** What was checked of a recording. Ones from before parts existed were checked whole, or the part that was picked. */
export function checkedSpans(video: {
  partsJson?: string | null; analysisCostJson: string; durationSec: number; segmentStartSec?: number | null; segmentEndSec?: number | null;
}): Span[] {
  if (video.partsJson) return parseRunParts(video.partsJson).done;
  if (video.analysisCostJson === '{}') return [];
  return video.segmentStartSec != null && video.segmentEndSec != null
    ? [{ startSec: video.segmentStartSec, endSec: video.segmentEndSec }] : [{ startSec: 0, endSec: video.durationSec }];
}

interface Timeline {
  durationSec: number; cues: TimedSpeechCue[]; beats?: number[]; peaks?: number[]; scenes?: number[];
  pauses?: Span[]; reactions?: number[]; replay?: Span[]; highlights?: Span[]; segment?: Span;
}

/**
 * One transcript of the parts checked so far: `part`'s lines and moments replace whatever `earlier` had there. Chapters,
 * the editor's lines and "ask for more" read the recording's transcript, not one part's. Pure.
 */
export function mergeParts<T extends Timeline>(earlier: T, part: T, span: Span): T {
  const times = (a: number[] | undefined, b: number[] | undefined) =>
    [...(a ?? []).filter((t) => t < span.startSec || t >= span.endSec), ...(b ?? [])].sort((x, y) => x - y);
  const stretches = <S extends Span>(a: S[] | undefined, b: S[] | undefined): S[] =>
    [...(a ?? []).filter((s) => s.endSec <= span.startSec || s.startSec >= span.endSec), ...(b ?? [])].sort((x, y) => x.startSec - y.startSec);
  const merged = {
    ...earlier, ...part,
    durationSec: Math.max(earlier.durationSec, part.durationSec),
    cues: stretches(earlier.cues, part.cues),
    beats: times(earlier.beats, part.beats), peaks: times(earlier.peaks, part.peaks), scenes: times(earlier.scenes, part.scenes),
    pauses: stretches(earlier.pauses, part.pauses), highlights: stretches(earlier.highlights, part.highlights),
    ...(earlier.reactions || part.reactions ? { reactions: times(earlier.reactions, part.reactions) } : {}),
    ...(earlier.replay || part.replay ? { replay: stretches(earlier.replay, part.replay) } : {}),
  };
  // From the first second checked to the last; the whole recording needs no such mark.
  const startSec = Math.min(earlier.segment?.startSec ?? 0, part.segment?.startSec ?? 0);
  const endSec = Math.max(earlier.segment?.endSec ?? merged.durationSec, part.segment?.endSec ?? merged.durationSec);
  if (startSec <= 0 && endSec >= merged.durationSec) delete merged.segment;
  else merged.segment = { startSec, endSec };
  return merged;
}
