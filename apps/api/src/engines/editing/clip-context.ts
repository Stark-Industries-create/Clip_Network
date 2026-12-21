import { SENTENCE_END, type TimedSpeechCue } from '@clip-network/clip-engine';
import { PORTUGUESE_STOP_WORDS, ptWord } from '@clip-network/shared';
import type { SelectedHighlight } from './source-automation.js';
import { topicSegments } from '../discovery/topic-segments.js';

/**
 * Keeping a clip understandable on its own: a moment must open with its setup and close on its payoff.
 * Works on any transcript (captions or whisper), with or without a ranking model.
 */

/** Openings that lean on what came before: connectives and pronouns pointing back. */
const DEPENDENT_OPENER = /^(?:and|but|so|because|'?cause|which|then|also|or|plus|anyway|otherwise|instead|that'?s why|that is why|that'?s what|that'?s the|this is why|it|it'?s|he|he'?s|she|she'?s|they|they'?re|them|him|her|those|these|yeah|yes|no|exactly|right|same|true)\b/i;
/**
 * Portuguese openings that lean back the same way: e, mas, então, porque, por isso, aí/daí, pronouns, sim/não.
 * Accented letters are letters here, so the word end is checked with \p{L} instead of \b. Words that are also
 * English or romanised Nepali are left out or need their accent ("AI is…", "dai" are not openers), and an opener
 * without an accent counts only when the rest of the line reads Portuguese ("E. coli…", "Ela founded…" do not).
 */
const DEPENDENT_OPENER_PT = /^(?:e|mas|ent[aã]o|porque|por isso|aí|daí|isso|isto|ele|ela|eles|elas|tamb[eé]m|ou|n[aã]o|exato|exatamente|né|pois [eé]|depois disso)(?![\p{L}\p{M}\p{N}'_-])/iu;
/** Common English words that are not Portuguese, weighed against Portuguese function words after an opener. */
const ENGLISH_COMMON = new Set(['the', 'is', 'are', 'was', 'were', 'of', 'to', 'in', 'and', 'it', 'this', 'that', 'with', 'for', 'on',
  'you', 'i', 'we', 'they', 'he', 'she', 'have', 'has', 'be', 'not', 'what', 'so', 'an', 'at', 'by', 'from']);

/** Whether the words after a Portuguese opener read as Portuguese: more of its function words than English ones. */
function restReadsPortuguese(rest: string) {
  let pt = 0;
  let en = 0;
  for (const word of rest.toLowerCase().match(/[\p{L}\p{M}']+/gu) ?? []) {
    if (PORTUGUESE_STOP_WORDS.has(word)) pt += 1;
    else if (ENGLISH_COMMON.has(word)) en += 1;
  }
  return pt >= 1 && pt > en;
}
/**
 * Nepali and Hindi first words that lean on what came before: and/then (र, अनि, और, फिर), but (तर, लेकिन), so (त्यसैले,
 * तो, इसलिए), because (किनभने, किनकि, क्योंकि), after that (त्यसपछि), that/he/she/they (त्यो, उनी, उ, उहाँ, उनीहरू, वो,
 * वह), yes/no (हो, होइन, हजुर, हाँ, नहीं). Devanagari has no \b, so the whole first word is compared.
 */
const DEPENDENT_OPENER_DEVANAGARI = new Set(['र', 'अनि', 'अनी', 'तर', 'त्यसैले', 'किनभने', 'किनकि', 'त्यसपछि', 'त्यो', 'त्यसो', 'उनी', 'उ',
  'उहाँ', 'उनीहरू', 'हो', 'होइन', 'हजुर', 'फेरि', 'और', 'लेकिन', 'तो', 'इसलिए', 'क्योंकि', 'फिर', 'वो', 'वह', 'हाँ', 'नहीं']);
/** Short reactions worth keeping after the payoff. */
const REACTION = /\b(?:ha(?:ha)+|lol|lmao|oh my god|omg|no way|what\??|wow|bro|dude|let'?s go|yes+|no+|holy|insane|crazy)\b/i;
/** Portuguese laughter, written in lowercase ("kkkk", "rsrs"; the acronym KKK is not laughter). */
const LAUGHTER_PT = /(?<![\p{L}\p{N}_])(?:k{3,}|(?:rs){2,})(?![\p{L}\p{N}_])/u;
/** Portuguese surprise said as an exclamation: "Nossa!" and "Sério?", not "nossa empresa". */
const SURPRISE_PT = /(?<![\p{L}\p{N}_])(?:caramba|meu deus|nossa(?=\s*(?:[!?.,…]|$))|s[eé]rio(?=\s*[!?]))(?![\p{L}\p{N}_])/iu;

/** Whether a line is a reaction (laughter, surprise) in English, Portuguese or Devanagari script. Pure. */
export function isReaction(text: string) {
  return REACTION.test(text) || LAUGHTER_PT.test(text) || SURPRISE_PT.test(text) || text.includes('हाहा');
}
const QUESTION = /\?["')\]]?$/;
/** A pause this long breaks the thread: context is not pulled across it. */
const THREAD_GAP_SEC = 1.5;
/** At most this much earlier speech is added for context. */
const MAX_SETUP_SEC = 20;
/** At most this much later speech is added to finish a sentence or answer a question. */
const MAX_PAYOFF_SEC = 12;

/** A speaker mark at the very end belongs to the next voice, which the clip no longer has ("Ellen. -"). */
const TRAILING_SPEAKER_MARK = /\s+(?:[-\u2013\u2014]+|>{2,})\s*$/;

/** The words a clip says, line after line, without a speaker mark left hanging at its end. Pure. */
export function spokenText(cues: readonly { text: string }[]) {
  return cues.map((cue) => cue.text.trim()).join(' ').replace(TRAILING_SPEAKER_MARK, '');
}

const opening = (text: string) => text.trim().replace(/^[^\p{L}\p{N}']+/u, '');

/**
 * A line that carries on the sentence before it although that one "ended": automatic captions put a full stop at
 * every pause, so "Shelby." then "explored a haunted museum in Vegas" is one sentence cut in two. A lowercase
 * opening (in a script with case) says so. Pure.
 */
export function continuesSentence(text: string) {
  const first = opening(text).charAt(0);
  return first !== '' && first !== first.toUpperCase() && first === first.toLowerCase();
}

/**
 * Lines that start the next segment of a video ("For our next wish…", "Moving on…", "Next up…"). A clip that runs
 * into one ends on the start of another story instead of on its own payoff.
 */
const NEXT_SEGMENT = /^(?:(?:for|and|now|so|okay|ok|alright|all right)[, ]+)?(?:(?:for|on to|onto) (?:our|the|my) next\b|(?:our|the|my) next (?:(?:few|couple(?: of)?|two|three|four|five|big|last|final) )?(?:wish(?:es)?|guests?|challenges?|questions?|stor(?:y|ies)|rounds?|topics?|ones?|things?|videos?|clips?|segments?|levels?|stops?|days?|persons?|people|kids?|surprises?)\b|next up\b|moving on\b|let'?s move on\b|speaking of which\b|on to the next\b|that brings us to\b|anyway[, ]+(?:let'?s|so|back to)\b)/i;

export function startsNextSegment(text: string) {
  return NEXT_SEGMENT.test(opening(text));
}

/**
 * A line moved by `deltaSec` onto another clock (recording seconds to clip seconds and back), its recognizer
 * word times with it. Moving only the line left its words on the old clock, and captions built from them
 * (timedWords prefers word times) then ran at recording times inside a 30-second clip.
 */
export function shiftCue<T extends TimedSpeechCue>(cue: T, deltaSec: number): T {
  return {
    ...cue, startSec: cue.startSec + deltaSec, endSec: cue.endSec + deltaSec,
    ...(cue.words ? { words: cue.words.map((word) => ({ ...word, startSec: word.startSec + deltaSec, endSec: word.endSec + deltaSec })) } : {}),
  };
}

/** A line cut to a window: its times, and any timed words, clamped to the window's edges. Pure. */
function cueWithin<T extends TimedSpeechCue>(cue: T, fromSec: number, toSec: number): T {
  const clamp = (sec: number) => Math.min(toSec, Math.max(fromSec, sec));
  return {
    ...cue, startSec: clamp(cue.startSec), endSec: clamp(cue.endSec),
    ...(cue.words ? { words: cue.words.filter((word) => word.endSec > fromSec && word.startSec < toSec)
      .map((word) => ({ ...word, startSec: clamp(word.startSec), endSec: clamp(word.endSec) })) } : {}),
  };
}

export function opensDependent(text: string) {
  const start = opening(text);
  if (DEPENDENT_OPENER.test(start)) return true;
  const pt = DEPENDENT_OPENER_PT.exec(start);
  if (pt && (/[^\x00-\x7f]/.test(pt[0]) || restReadsPortuguese(start.slice(pt[0].length)))) return true;
  const first = /^[\p{L}\p{M}]+/u.exec(start)?.[0];
  return first !== undefined && DEPENDENT_OPENER_DEVANAGARI.has(first);
}

/** Index of the first and last cue inside [startSec, endSec], or null when no speech is inside. */
function cueRange(cues: readonly TimedSpeechCue[], startSec: number, endSec: number) {
  let first = -1;
  let last = -1;
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i]!;
    if (cue.endSec <= startSec + 0.05 || cue.startSec >= endSec - 0.05) continue;
    if (first < 0) first = i;
    last = i;
  }
  return first < 0 ? null : { first, last };
}

/** Where the sentence holding cue `i` begins, without crossing a long pause. */
function sentenceStart(cues: readonly TimedSpeechCue[], i: number) {
  let j = i;
  while (j > 0 && !SENTENCE_END.test(cues[j - 1]!.text.trim()) && cues[j]!.startSec - cues[j - 1]!.endSec < THREAD_GAP_SEC) j--;
  return j;
}

export interface ContextLimits {
  /** Longest the clip may become. */
  maxSec: number;
  /** Neighbouring clips: the edges never move into them. */
  notBefore?: number | undefined;
  notAfter?: number | undefined;
}

/**
 * Move a moment's edges so it can be watched on its own: back to the setup when it opens mid-thought or on
 * an answer whose question was cut, forward to the end of the sentence, through the answer when it ends on
 * a question, and over a short reaction right after. Never longer than `maxSec`, never into a neighbour,
 * never across a long pause. The moment itself stays.
 */
export function extendForContext(highlight: SelectedHighlight, cues: readonly TimedSpeechCue[], durationSec: number,
  limits: ContextLimits): SelectedHighlight {
  const range = cueRange(cues, highlight.startSec, highlight.endSec);
  if (!range) return highlight;
  const notBefore = Math.max(0, limits.notBefore ?? 0);
  const notAfter = Math.min(durationSec, limits.notAfter ?? durationSec);
  let { first, last } = range;
  // Measured on the cut that would be returned, which keeps the moment's own padding around the cues.
  const fits = (from: number, to: number) =>
    Math.max(highlight.endSec, cues[to]!.endSec) - Math.min(highlight.startSec, cues[from]!.startSec) <= limits.maxSec &&
    cues[from]!.startSec >= notBefore && cues[to]!.endSec <= notAfter;

  // The setup: up to three steps back, each a whole earlier sentence spoken without a long pause.
  for (let step = 0; step < 3 && first > 0; step++) {
    const previous = cues[first - 1]!;
    const joined = cues[first]!.startSec - previous.endSec < THREAD_GAP_SEC;
    const needsSetup = opensDependent(cues[first]!.text) || QUESTION.test(previous.text.trim()) ||
      !SENTENCE_END.test(previous.text.trim());
    if (!joined || !needsSetup) break;
    const from = sentenceStart(cues, first - 1);
    if (highlight.startSec - cues[from]!.startSec > MAX_SETUP_SEC || !fits(from, last)) break;
    first = from;
  }

  // The payoff: finish the sentence, then the answer to a closing question, then a short reaction.
  const canAdd = (to: number) => to < cues.length && cues[to]!.startSec - cues[to - 1]!.endSec < THREAD_GAP_SEC &&
    cues[to]!.endSec - highlight.endSec <= MAX_PAYOFF_SEC && fits(first, to);
  const unfinished = (i: number) => !SENTENCE_END.test(cues[i]!.text.trim()) || (cues[i + 1] !== undefined && continuesSentence(cues[i + 1]!.text));
  while (unfinished(last) && canAdd(last + 1)) last++;
  if (QUESTION.test(cues[last]!.text.trim())) {
    let to = last;
    while (canAdd(to + 1)) {
      to++;
      if (SENTENCE_END.test(cues[to]!.text.trim()) && !QUESTION.test(cues[to]!.text.trim())) break;
    }
    if (to > last && SENTENCE_END.test(cues[to]!.text.trim()) && !QUESTION.test(cues[to]!.text.trim())) last = to;
  }
  const next = cues[last + 1];
  if (next && next.startSec - cues[last]!.endSec < 1.2 && (next.text.trim().match(/\S+/g) ?? []).length <= 4 &&
    isReaction(next.text) && canAdd(last + 1)) last++;

  // The end: never into the start of the next segment. The cut ends on the line before it, when what stays is still
  // at least half the moment.
  let cutEnd = false;
  for (let i = Math.max(first + 1, range.first + 1); i <= last; i++) {
    if (!startsNextSegment(cues[i]!.text)) continue;
    const keptSec = cues[i - 1]!.endSec - cues[first]!.startSec;
    if (keptSec >= (highlight.endSec - highlight.startSec) / 2) { last = i - 1; cutEnd = true; }
    break;
  }

  if (first === range.first && last === range.last) return highlight;
  const startSec = Math.min(highlight.startSec, cues[first]!.startSec);
  const endSec = cutEnd ? cues[last]!.endSec : Math.max(highlight.endSec, cues[last]!.endSec);
  const inside = cues.slice(first, last + 1);
  return {
    ...highlight, startSec, endSec,
    transcript: spokenText(inside),
    cues: inside.map((cue) => shiftCue(cue, -startSec)),
  };
}

/**
 * The stories of a recording: topic segments (lexical cohesion, long silences) split again wherever a line starts
 * the next segment ("For our next wish…"). Fine-grained on purpose: a story in a challenge or vlog video is often
 * 30-90 seconds. Pure.
 */
export function storySpans(cues: readonly TimedSpeechCue[]): { startSec: number; endSec: number }[] {
  const spans: { startSec: number; endSec: number }[] = [];
  for (const segment of topicSegments(cues, { blockWords: 25, windowBlocks: 2, minSegmentSec: 20, pauseBoundarySec: 4 })) {
    let from = segment.firstCue;
    for (let i = segment.firstCue + 1; i <= segment.lastCue; i++) {
      if (!startsNextSegment(cues[i]!.text)) continue;
      spans.push({ startSec: cues[from]!.startSec, endSec: cues[i - 1]!.endSec });
      from = i;
    }
    spans.push({ startSec: cues[from]!.startSec, endSec: cues[segment.lastCue]!.endSec });
  }
  return spans;
}

/**
 * Grow a moment to the whole story around it, when that story is no longer than `maxSec` and does not reach into
 * a neighbouring clip: on to the story's last line, and back to its first only when the moment opens leaning on
 * what came before. A moment that opens on its own strong line keeps that opening (the hook stays first). A moment
 * in a story that runs longer (a long conversation on one subject) keeps its own edges. Never shrinks. Pure.
 */
export function completeStory(highlight: SelectedHighlight, cues: readonly TimedSpeechCue[],
  stories: readonly { startSec: number; endSec: number }[], limits: ContextLimits): SelectedHighlight {
  const middle = (highlight.startSec + highlight.endSec) / 2;
  const story = stories.find((span) => span.startSec <= middle && span.endSec >= middle);
  if (!story) return highlight;
  const firstLine = cues.find((cue) => cue.endSec > highlight.startSec + 0.05);
  const needsSetup = firstLine !== undefined && opensDependent(firstLine.text);
  const startSec = needsSetup ? Math.min(highlight.startSec, story.startSec) : highlight.startSec;
  const endSec = Math.max(highlight.endSec, story.endSec);
  if (endSec - startSec > limits.maxSec) return highlight;
  if ((limits.notBefore !== undefined && startSec < limits.notBefore) || (limits.notAfter !== undefined && endSec > limits.notAfter)) return highlight;
  if (startSec === highlight.startSec && endSec === highlight.endSec) return highlight;
  // Every line the cut plays, even in part, trimmed to the cut's edges (a line it starts inside is still heard).
  const inside = cues.filter((cue) => cue.endSec > startSec + 0.05 && cue.startSec < endSec - 0.05)
    .map((cue) => cueWithin(cue, startSec, endSec));
  if (!inside.length) return highlight;
  return {
    ...highlight, startSec, endSec,
    transcript: spokenText(inside),
    cues: inside.map((cue) => shiftCue(cue, -startSec)),
    reasons: { ...highlight.reasons, story: 'Runs from the start of its story to its end.' },
  };
}

/**
 * How well a cut stands on its own (0-100) and why, from its edges: does it open with its setup and close
 * on a finished thought? Null when no speech is inside (pure gameplay): there is nothing to judge.
 */
export function flowCheck(cues: readonly TimedSpeechCue[], startSec: number, endSec: number): { score: number; reason: string } | null {
  const range = cueRange(cues, startSec, endSec);
  if (!range) return null;
  const firstCue = cues[range.first]!;
  const lastCue = cues[range.last]!;
  const before = cues[range.first - 1];
  const after = cues[range.last + 1];
  const problems: [number, string][] = [];
  const word = opening(firstCue.text).match(/^[\p{L}']+/u)?.[0];
  if (before && QUESTION.test(before.text.trim()) && firstCue.startSec - before.endSec < 2) {
    problems.push([35, 'It opens on an answer whose question is cut off.']);
  } else if (opensDependent(firstCue.text) && before && firstCue.startSec - before.endSec < THREAD_GAP_SEC) {
    problems.push([35, `It opens mid-thought ("${word ? word.charAt(0).toUpperCase() + word.slice(1) : 'So'}…"), leaning on what came before.`]);
  }
  if (!SENTENCE_END.test(lastCue.text.trim()) && after && after.startSec - lastCue.endSec < 1) {
    problems.push([30, 'It ends in the middle of a sentence.']);
  } else if (QUESTION.test(lastCue.text.trim()) && after && after.startSec - lastCue.endSec < 2) {
    problems.push([25, 'It ends on a question that is answered after the cut.']);
  }
  const score = Math.max(0, 100 - problems.reduce((sum, [penalty]) => sum + penalty, 0));
  return { score, reason: problems.length ? problems.map(([, text]) => text).join(' ') : 'It opens with its own setup and ends on a finished thought.' };
}

/**
 * Add the flow check to a moment: the "makes sense alone" score (averaged with the model's own view when it
 * gave one), the reason, and a rank lowered for cuts that do not stand alone.
 */
export function withFlow(highlight: SelectedHighlight, cues: readonly TimedSpeechCue[]): SelectedHighlight {
  const flow = flowCheck(cues, highlight.startSec, highlight.endSec);
  if (!flow) return highlight;
  // Checking again (after the edges moved) replaces the earlier check instead of adding to it.
  const previous = highlight.flow;
  const model = previous ? previous.model : highlight.scores?.context;
  const context = model === undefined ? flow.score : Math.round((model + flow.score) / 2);
  const penalty = (100 - flow.score) / 5;
  return {
    ...highlight,
    rank: highlight.rank + (previous?.penalty ?? 0) - penalty,
    scores: { ...highlight.scores, context },
    flow: { score: flow.score, penalty, ...(model !== undefined ? { model } : {}) },
    reasons: { ...highlight.reasons, flowCheck: flow.reason },
  };
}

/** Bait the campaign clickbait rule would also catch, plus shouting and links. */
const BAIT = /\b(you won'?t believe|shocking|gone wrong|must see|watch till the end|\(?not clickbait\)?)\b|!{2,}|https?:\/\//i;

/**
 * The vocabulary of generated filler titles ("Unlocking Mastery: The Power of In-Person Learning", "Navigating
 * the Pain of Love", "Unleash Your Creative Journey"). A person would not title a clip of their own talk this way,
 * and viewers read it as machine copy, so a title using it is replaced by a line the speaker actually said.
 */
export const AI_TITLE_CLICHE = new RegExp([
  String.raw`\bunlock(?:s|ed|ing)?\b`, String.raw`\bunleash(?:es|ed|ing)?\b`, String.raw`\bthe power of\b`, String.raw`\bjourney\b`,
  String.raw`\bnavigat(?:e|es|ed|ing)\b`, String.raw`\bembrac(?:e|es|ed|ing)\b`, String.raw`\bmaster(?:y|ing)\b`, String.raw`\bgame[- ]?changer\b`,
  String.raw`\brevolutioni[sz](?:e|es|ed|ing)\b`, String.raw`\btransformative\b`, String.raw`\belevat(?:e|es|ed|ing)\b`, String.raw`\bdelv(?:e|es|ing)\b`,
  String.raw`\bdive (?:deep )?into\b`, String.raw`\bdeep dive\b`, String.raw`\bultimate guide\b`, String.raw`\bmind[- ]?blowing\b`,
  String.raw`\bsecrets? (?:of|to|behind)\b`, String.raw`\bdiscover (?:the|how|why|your)\b`, String.raw`\bthe art of\b`, String.raw`\bresilience\b`,
  String.raw`\bempower(?:s|ed|ing|ment)?\b`, String.raw`\bunveil(?:s|ed|ing)?\b`, String.raw`\btapestry\b`, String.raw`\bepic\b`,
].join('|'), 'i');
/** Pictographic emoji and their joiners. A clip title is words. */
const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}]/u;
/** "Big Topic: The Thing About It", the two-part headline shape generated titles fall into. */
const HEADLINE_COLON = /^[^:]{3,40}:\s+(?:the|why|how|what|a|an|from|finding|turning)\b/i;

/** Whether a title reads like generated filler (cliché vocabulary, emoji, or the "Topic: The Point" headline shape). */
export function isSloppyTitle(title: string) {
  return AI_TITLE_CLICHE.test(title) || EMOJI.test(title) || HEADLINE_COLON.test(title);
}

/** A model-written title when it is a usable one: a plain sentence of 8-60 characters without bait or generated filler. */
export function usableModelTitle(title: string | undefined) {
  const text = title?.replace(/\s+/g, ' ').trim().replace(/^["'“]+|["'”]+$/g, '');
  if (!text || text.length < 8 || text.length > 60 || BAIT.test(text) || isSloppyTitle(text)) return undefined;
  const letters = text.replace(/[^\p{L}]/gu, '');
  // All capitals is shouting; scripts without capitals (Devanagari) have nothing to shout with.
  if (letters.length >= 8 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) return undefined;
  return text.replace(/\.$/, '');
}

/** Words that carry nothing on their own: hesitations, backchannel and starters. */
// With Portuguese hesitations, backchannel and starters after "oh" ("né", "tá", "então", "tipo", "beleza").
const FILLER_WORD = /^(?:um+|uh+|uhm+|erm+|er+|ah+|hm+|mm+|mhm+|uh-huh|yeah|yep|yup|okay|ok|alright|so|well|like|right|anyway|cool|and|but|oh|h+u+m+|a+h+n+|eh+|aham|uhum|né|tá|então|tipo|bom|beleza|pois|enfim|e|mas|é)$/i;
/** Two-word fillers, checked before single words. */
const FILLER_PAIR = /^(?:you know|i mean|all right|kind of|sort of|tipo assim|quer dizer|pois é|tá bom|e aí|sabe né)$/i;

const tokens = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}'-]+/gu) ?? [];

/** Whether a line says nothing but filler ("Yeah.", "Um, okay so", "All right. Yeah."). A laugh or a reaction is not filler. */
export function isFillerLine(text: string) {
  if (isReaction(text)) return false;
  const words = tokens(text);
  if (!words.length) return true;
  for (let i = 0; i < words.length; i++) {
    if (i + 1 < words.length && FILLER_PAIR.test(`${words[i]} ${words[i + 1]}`)) { i++; continue; }
    if (!FILLER_WORD.test(words[i]!)) return false;
  }
  return true;
}

/** Leading hesitations dropped from the first line's words ("Um, so, the reason..." starts at "the reason"). */
// Portuguese "é" is the verb ("É muito difícil"), so it is never dropped from the front of a line.
const LEADING_FILLER_WORD = /^(?:um+|uh+|uhm+|erm+|er+|ah+|hm+|mm+|so|well|okay|ok|yeah|like|alright|h+u+m+|a+h+n+|eh+|então|bom|tipo|né|tá)$/i;

/**
 * Tighten a moment's edges so the first second is speech that matters and the last line is the payoff:
 * whole lines of filler are dropped at both ends ("Yeah. Okay so." before the story, "All right. Yeah." after
 * it), and with recognizer word times, hesitations at the start of the first line too. A reaction (laughter,
 * "no way") is never dropped, and the moment never becomes shorter than `minSec`.
 *
 * A clip whose last line stops mid-sentence (the extension could not finish it: a neighbouring moment, the longest
 * clip or the payoff limit was in the way) ends instead on its last line that finishes a sentence, when that keeps
 * at least `minSec` and two thirds of the clip. Ending on a whole thought beats ending on "I never really had a
 * dad growing". Lines without punctuation (no line ends a sentence) are left as they are.
 */
export function trimFillerEdges(highlight: SelectedHighlight, minSec = 8): SelectedHighlight {
  const cues = highlight.cues;
  if (cues.length < 2) return highlight;
  let first = 0;
  let last = cues.length - 1;
  const length = (from: number, to: number) => cues[to]!.endSec - cues[from]!.startSec;
  while (first < last && isFillerLine(cues[first]!.text) && length(first + 1, last) >= minSec) first++;
  while (last > first && isFillerLine(cues[last]!.text) && length(first, last - 1) >= minSec) last--;
  const endsSentence = (i: number) => SENTENCE_END.test(cues[i]!.text.trim());
  if (!endsSentence(last) && !isReaction(cues[last]!.text)) {
    let whole = last - 1;
    while (whole >= first && !endsSentence(whole)) whole--;
    if (whole >= first && length(first, whole) >= minSec && length(first, whole) >= (2 / 3) * length(first, last)) last = whole;
  }
  let opening = cues[first]!;
  // Hesitations at the start of the first line, when its words are timed on the same clock as the line.
  const words = opening.words ?? [];
  const sameClock = words.length > 1 && words[0]!.startSec >= opening.startSec - 0.5 && words.at(-1)!.endSec <= opening.endSec + 0.5;
  if (sameClock) {
    let skip = 0;
    // "Um" is also Portuguese for "a" or "one" ("Um milhão…"): a hesitation only when set off or followed by English.
    const hesitation = (i: number) => LEADING_FILLER_WORD.test(tokens(words[i]!.text).join(' ')) && !(
      /^um$/i.test(words[i]!.text.trim()) &&
      restReadsPortuguese(words.slice(i + 1).map((w) => w.text).join(' ')));
    while (skip < Math.min(3, words.length - 2) && hesitation(skip)) skip++;
    const rest = words.slice(skip);
    if (skip && length(first, last) - (rest[0]!.startSec - opening.startSec) >= minSec) {
      const text = rest.map((w) => w.text.trim()).join(' ').replace(/\s+([,.!?;:])/g, '$1');
      opening = { ...opening, startSec: rest[0]!.startSec, text: text.charAt(0).toUpperCase() + text.slice(1), words: rest };
    }
  }
  if (first === 0 && last === cues.length - 1 && opening === cues[0]) return highlight;
  const kept = [opening, ...cues.slice(first + 1, last + 1)];
  const shift = opening.startSec;
  return {
    ...highlight,
    startSec: highlight.startSec + shift,
    endSec: highlight.startSec + kept.at(-1)!.endSec,
    transcript: spokenText(kept),
    cues: kept.map((cue) => shiftCue(cue, -shift)),
  };
}

/** Openings that stop a scroll: a question, a number, a stake, a contrast, a strong claim. */
const HOOK_SIGNALS: [RegExp, number][] = [
  [/^(?:why|how|what|who|when|would|have you|did you|do you|is it|can you)\b[^.!]*\?/i, 0.35],
  [/\b\d[\d,.]*\s*(?:%|percent|k\b|million|billion|thousand|hundred|dollars?|years?|hours?|days?)|\$\d/i, 0.25],
  [/\b(?:never|nobody|no one|everyone|worst|best|biggest|first time|last time|only|almost|nearly)\b/i, 0.2],
  [/\b(?:but|until|except|instead|turns out|the problem|the truth|the reason|the mistake|the moment)\b/i, 0.15],
  [/\b(?:quit|fired|lost|broke|died|crashed|banned|cried|failed|won|stole|lied|scared|hate|love)\b/i, 0.2],
  [/^(?:i|you|we|my|your)\b/i, 0.1],
  // Portuguese, with the same weights.
  [/^(?:por ?que|porquê|como|o que|quem|quando|você já|vocês já|será que|já pensou)(?![\p{L}\p{N}])[^.!]*\?/iu, 0.35],
  [ptWord('\\d[\\d,.]*\\s*(?:%|por cento|mil|milh[õo]es|milh[ãa]o|bilh[õo]es|reais|anos|horas|dias)'), 0.25],
  [/R\$\s?\d/i, 0.25],
  [ptWord('nunca|ninguém|todo mundo|pior|melhor|maior|primeira vez|última vez|só|quase'), 0.2],
  [ptWord('mas|até que|em vez de|acabou que|o problema|a verdade|o motivo|o erro|o momento'), 0.15],
  [ptWord('pedi demissão|demitido|demitida|perdi|quebrei|faliu|morreu|bati|banido|banida|chorei|falhei|ganhei|roubou|mentiu|odeio|amo'), 0.2],
  [/^(?:eu|você|vocês|a gente|nós|meu|minha|seu|sua)(?![\p{L}\p{N}])/iu, 0.1],
];
/** Openings that make a viewer wait: meta talk about the video or the show instead of the moment. */
const HOOK_DRAG = /^(?:so )?(?:let me|let's|i'?m (?:gonna|going to)|we'?re (?:gonna|going to)|today|in this (?:video|episode)|before (?:we|i) (?:start|begin)|first of all|um|uh|okay|alright|all right|yeah|hi|hey|hello|welcome)\b/i;
/** The same in Portuguese ("então, hoje eu vou", "fala galera", "nesse vídeo"). */
const HOOK_DRAG_PT = /^(?:então,? |bom,? )?(?:deixa eu|vou te|vou mostrar|vamos|hoje|neste vídeo|nesse vídeo|neste episódio|nesse episódio|antes de começar|primeiro de tudo|hum|ahn|beleza|olá|oi|fala,? galera|e aí|salve|bem-vindos?|sejam bem-vindos)(?![\p{L}\p{N}])/iu;

/**
 * How strongly the first seconds of a moment hook a viewer, from -0.5 to 1, read from its opening words (about
 * the first twelve, roughly three seconds of speech). A heuristic, not a measurement: it orders otherwise similar
 * cuts so that one opening on a question, a stake or a number beats one opening on throat-clearing.
 */
export function hookStrength(text: string) {
  const opening = text.replace(/\s+/g, ' ').trim().split(' ').slice(0, 12).join(' ');
  if (!opening) return 0;
  let score = 0;
  for (const [pattern, weight] of HOOK_SIGNALS) if (pattern.test(opening)) score += weight;
  if (HOOK_DRAG.test(opening) || HOOK_DRAG_PT.test(opening)) score -= 0.4;
  if (isFillerLine(opening.split(/(?<=[.!?])\s/)[0] ?? '')) score -= 0.1;
  return Math.max(-0.5, Math.min(1, Math.round(score * 100) / 100));
}

/**
 * Drop moments that repeat another: overlapping by more than 40 % of the shorter one, or saying mostly the
 * same words (more than 70 % shared). The earlier entry wins, so pass the list best first.
 */
export function dropNearDuplicates<T extends { startSec: number; endSec: number; transcript: string }>(ranked: readonly T[]): T[] {
  const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []);
  const kept: { item: T; words: Set<string> }[] = [];
  for (const item of ranked) {
    const own = words(item.transcript);
    const repeats = kept.some(({ item: other, words: theirs }) => {
      const overlap = Math.min(item.endSec, other.endSec) - Math.max(item.startSec, other.startSec);
      const shorter = Math.min(item.endSec - item.startSec, other.endSec - other.startSec);
      if (overlap > 0.4 * shorter) return true;
      if (!own.size || !theirs.size) return false;
      const shared = [...own].filter((w) => theirs.has(w)).length;
      return shared / Math.min(own.size, theirs.size) > 0.7 && Math.min(own.size, theirs.size) >= 8;
    });
    if (!repeats) kept.push({ item, words: own });
  }
  return kept.map(({ item }) => item);
}
