import { z } from 'zod';
import { ptWord, PORTUGUESE_STOP_WORDS } from './portuguese.js';

/**
 * "Creative DNA" of a clip candidate: what kind of opening it has, how fast and loud it is, what it is
 * about and how it is laid out. Stored on Highlight (the candidate) and ClipVersion (as posted) so later
 * ranking can learn which kinds of clips do well for a creator (docs/RANKING_FUNNEL_RESEARCH.md, Phase 1).
 * Computed from cheap signals only; no model call.
 */

export const CREATIVE_SIGNALS_VERSION = 1;

export const HOOK_TYPES = ['QUESTION', 'NUMBER', 'CONFLICT', 'REVEAL', 'STORY_OPEN', 'BOLD_CLAIM', 'NONE'] as const;
export type HookType = (typeof HOOK_TYPES)[number];

export const CreativeSignalsSchema = z.object({
  v: z.number().int(),
  hookType: z.enum(HOOK_TYPES),
  category: z.string(),
  contentType: z.string().optional(),
  topics: z.array(z.string()),
  layout: z.string(),
  captionStyle: z.string(),
  durationSec: z.number(),
  /** Spoken words per second of clip. */
  pacingWps: z.number(),
  /** Loud audio moments inside the clip. */
  loudPeaks: z.number().int(),
  /** Seconds into the clip of the first loud moment, when there is one. */
  firstPeakSec: z.number().optional(),
  /** Share of the clip overlapping the platform's most-replayed peaks (0-1). Reserved: not measured yet. */
  replayedOverlap: z.number().optional(),
  /** Chat messages per window against the channel's baseline (z-score). Reserved: no chat ingestion yet. */
  chatVelocityZ: z.number().optional(),
  /** Output shape of a posted version; absent means vertical 9:16. */
  format: z.string().optional(),
  /** Set on a version a person edited after the candidate was chosen. */
  edited: z.boolean().optional(),
  /** Which inputs the signals came from: transcript, audio, model. */
  signalSources: z.array(z.string()),
});
export type CreativeSignals = z.infer<typeof CreativeSignalsSchema>;

/** The opening this many seconds long decides the hook type. */
export const HOOK_WINDOW_SEC = 4;

const HOOK_RULES: readonly [HookType, RegExp][] = [
  ['QUESTION', /\?|^(who|what|why|how|when|where|which|did|do|does|have|has|is|are|can|could|would|should|will)\b/i],
  ['NUMBER', /^\W*(\d+|one|two|three|four|five|six|seven|eight|nine|ten|first|top)\b|\b\d+(\.\d+)?\s?(%|percent|k|million|billion|dollars?|years?|hours?|days?)\b|\$\d/i],
  ['CONFLICT', /\b(wrong|never|stop|worst|hate|lie|lied|lying|fight|versus|vs\.?|disagree|argue|problem with|mistake)\b/i],
  ['REVEAL', /\b(secret|turns out|truth|nobody knows|no one knows|reveal(ed)?|actually|here'?s (why|how|what)|the real reason|found out)\b/i],
  ['STORY_OPEN', /^\W*(so|one (time|day)|when i|i was|i remember|yesterday|last (week|night|year|month)|back when|the other day)\b/i],
  ['BOLD_CLAIM', /!|\b(best|always|everyone|everybody|nobody|biggest|greatest|most|guarantee|literally|insane|crazy|changed my life)\b/i],
  // Portuguese, checked after the English rules in the same order of types.
  ['QUESTION', /^\W*(?:por ?que|porquê|como|quando|onde|quem|qual|quais|o que|você já|vocês já|será que)(?![\p{L}\p{N}])/iu],
  ['NUMBER', ptWord('\\d+(?:[.,]\\d+)?\\s?(?:%|por cento|mil|milh[õo]es|milh[ãa]o|bilh[õo]es|reais|anos|horas|dias)|um|dois|duas|três|quatro|cinco|seis|sete|oito|nove|dez|primeir[oa]')],
  ['NUMBER', /R\$\s?\d/i],
  ['CONFLICT', ptWord('errado|errada|nunca|pare|pior|odeio|mentira|mentiu|briga|contra|problema com|erro')],
  ['REVEAL', ptWord('segredo|na verdade|a verdade|ninguém sabe|descobri|o verdadeiro motivo|o motivo real|acabou que')],
  ['STORY_OPEN', /^\W*(?:então|uma vez|um dia|quando eu|eu estava|eu tava|lembro|ontem|semana passada|ano passado|outro dia)(?![\p{L}\p{N}])/iu],
  ['BOLD_CLAIM', ptWord('melhor|sempre|todo mundo|ninguém|maior|garanto|literalmente|insano|louco|mudou minha vida')],
];

/** Hook type of a clip's opening words (English and Portuguese cues; other languages fall back to NONE). */
export function classifyHook(opening: string): HookType {
  const text = opening.trim();
  if (!text) return 'NONE';
  return HOOK_RULES.find(([, pattern]) => pattern.test(text))?.[0] ?? 'NONE';
}

const STOPWORDS = new Set(('about after again also because been before being could didn doesn going gonna great just know like '
  + 'little maybe really right something still their there these thing things think those through want wanna where which '
  + 'while would yeah youre theyre thats theres what when with your have this that from they them then than just were will').split(' '));

/** The most repeated content words of a transcript (at least 5 letters, not filler), most frequent first. */
export function topKeywords(transcript: string, limit = 5): string[] {
  const counts = new Map<string, number>();
  for (const word of transcript.toLowerCase().replace(/[’']/g, '').match(/\p{L}{5,}/gu) ?? []) {
    if (!STOPWORDS.has(word) && !PORTUGUESE_STOP_WORDS.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return [...counts].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([word]) => word);
}

export interface CreativeSignalsInput {
  /** Clip-relative speech cues. */
  cues: readonly { startSec: number; endSec: number; text: string }[];
  transcript: string;
  durationSec: number;
  category: string;
  contentType?: string | undefined;
  layout: string;
  captionStyle: string;
  /** Required topics or campaign terms the clip mentions. */
  matchedTopics?: readonly string[] | undefined;
  /** Loud moments, clip-relative seconds. Undefined when the audio was not measured. */
  peaks?: readonly number[] | undefined;
  /** True when a model chose or scored the moment. */
  modelRanked?: boolean | undefined;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function creativeSignalsFor(input: CreativeSignalsInput): CreativeSignals {
  const opening = input.cues.filter((cue) => cue.startSec < HOOK_WINDOW_SEC).map((cue) => cue.text).join(' ')
    || input.transcript.split(/(?<=[.!?])\s/)[0] || '';
  const words = input.transcript.trim() ? input.transcript.trim().split(/\s+/).length : 0;
  const peaks = (input.peaks ?? []).filter((t) => t >= 0 && t <= input.durationSec).sort((a, b) => a - b);
  const topics = [...new Set([...(input.matchedTopics ?? []).map((t) => t.toLowerCase()), ...topKeywords(input.transcript)])].slice(0, 8);
  return {
    v: CREATIVE_SIGNALS_VERSION,
    hookType: classifyHook(opening),
    category: input.category,
    ...(input.contentType ? { contentType: input.contentType } : {}),
    topics,
    layout: input.layout,
    captionStyle: input.captionStyle,
    durationSec: round2(input.durationSec),
    pacingWps: input.durationSec > 0 ? round2(words / input.durationSec) : 0,
    loudPeaks: peaks.length,
    ...(peaks.length ? { firstPeakSec: round2(peaks[0]!) } : {}),
    signalSources: ['transcript', ...(input.peaks ? ['audio'] : []), ...(input.modelRanked ? ['model'] : [])],
  };
}

/** Parse stored signals; null when absent or written by an incompatible version. */
export function parseCreativeSignals(json: string | null | undefined): CreativeSignals | null {
  if (!json) return null;
  try {
    const parsed = CreativeSignalsSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Signals of a posted version: the candidate's, with what the version changed. A trimmed version keeps
 * the candidate's hook type and pacing, which may no longer match its new opening exactly.
 */
export function signalsForVersion(base: CreativeSignals,
  version: { layout: string; captionStyle: string; durationSec: number; format?: string | undefined; edited: boolean }): CreativeSignals {
  const { format: _format, edited: _edited, ...rest } = base;
  return {
    ...rest,
    layout: version.layout, captionStyle: version.captionStyle, durationSec: round2(version.durationSec),
    ...(version.format && version.format !== 'VERTICAL_9_16' ? { format: version.format } : {}),
    ...(version.edited ? { edited: true } : {}),
  };
}

/*
 * Moments the transcript rules picked carry no model category, reason or reaction grade. The helpers below read
 * them from the measured signals instead, so the review page can say why a moment was picked and the scores of a
 * recording's picks differ by what actually happens in them.
 */

const LAUGHTER = /\b(ha(ha)+|lol|lmao|lmfao|rofl)\b|\[(laughter|laughs|laughing)\]/i;

/** A category for a rule-picked talk moment: what its audio and opening words show, else OTHER. */
export function ruleCategory(signals: Pick<CreativeSignals, 'hookType' | 'loudPeaks'>, transcript: string) {
  if (LAUGHTER.test(transcript)) return 'FUNNY';
  if (signals.loudPeaks >= 2) return 'REACTION';
  switch (signals.hookType) {
    case 'STORY_OPEN': return 'STORY';
    case 'CONFLICT': case 'BOLD_CLAIM': return 'HOT_TAKE';
    case 'REVEAL': case 'NUMBER': return 'INSIGHT';
    default: return 'OTHER';
  }
}

const HOOK_REASONS: Partial<Record<HookType, string>> = {
  QUESTION: 'Opens with a question', NUMBER: 'Opens with a number', CONFLICT: 'Opens on a disagreement',
  REVEAL: 'Opens with a reveal', STORY_OPEN: 'Opens a story', BOLD_CLAIM: 'Opens with a bold claim',
};

/** One plain sentence on why the rules picked a moment, from its measured signals. */
export function ruleReason(signals: Pick<CreativeSignals, 'hookType' | 'loudPeaks' | 'firstPeakSec' | 'pacingWps'>,
  matchedTopics: readonly string[] = []) {
  const parts: string[] = [];
  const hook = HOOK_REASONS[signals.hookType];
  if (hook) parts.push(hook);
  if (signals.loudPeaks > 0) {
    const sec = signals.firstPeakSec === undefined ? undefined : Math.round(signals.firstPeakSec);
    const at = sec === undefined ? '' : sec <= 1 ? ' right at the start' : ` ${sec} seconds in`;
    parts.push(signals.loudPeaks === 1 ? `a loud reaction${at}` : `${signals.loudPeaks} loud reactions, the first${at}`);
  }
  if (matchedTopics.length) parts.push(`mentions ${matchedTopics.slice(0, 2).join(' and ')}`);
  if (!parts.length && signals.pacingWps >= 3) parts.push('Fast, steady talk all the way through');
  if (!parts.length) return 'A complete stretch of clear speech, picked by its words alone.';
  const sentence = parts.join(', ');
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
}

/**
 * A reaction grade (0-100) for a rule pick from its loud audio peaks; undefined when the audio was not measured.
 * `usualPeaks` is how many a stretch this long has on average in its recording: as loud as usual grades 65, three
 * times as loud 80. A count alone gave nearly every clip of a loud stream the top grade.
 */
export function ruleReactionScore(loudPeaks: number | undefined, usualPeaks?: number) {
  if (loudPeaks === undefined) return undefined;
  if (!usualPeaks || !(usualPeaks > 0)) return Math.min(95, 35 + 20 * loudPeaks);
  const times = loudPeaks / usualPeaks;
  return Math.round(35 + 60 * (times / (times + 1)));
}
