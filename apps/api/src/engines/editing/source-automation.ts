import { autoApproveClips, logSafeError } from '../distribution/pipeline.js';
import { ORIGINAL_REMOVED_MESSAGE } from './media-errors.js';
import { seriesAutopilotEnabled } from '../discovery/series-planner.js';
import { planRecordingSeries } from './clip-series.js';
import { resolveStyle, storedStyleOnPlan } from './editing-styles.js';
import { signalFit } from './signal.js';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { Prisma, type ClipJob, type PrismaClient } from '@prisma/client';
import { buildWordSyncedAss, SENTENCE_END, planSequence, sequenceFit, type TimedSpeechCue } from '@clip-network/clip-engine';
import { loadLearnedModel, shadowPrediction } from '../../services/ranking-weights.js';
import { chatPeaksForRecording } from '../../services/chat-activity.js';
import { twitchViewerClipPeaks } from '../../services/twitch-clips.js';
import { bookFastFirstVideo } from '../../services/fast-first-video.js';
import { sharedScore } from './content-signal.js';
import { strategyFit, strategyScore, STRATEGY_LABELS, type ContentStrategy } from '../discovery/strategy.js';
import { topicSegments } from '../discovery/topic-segments.js';

/** Letters, combining marks (Devanagari vowel signs are \p{M}) and digits form one word. */
const WORD = /[\p{L}\p{M}\p{N}]+/gu;
/**
 * Payoff cues. `\b` does not work around Devanagari, so Hindi and Nepali terms are matched as plain
 * substrings: because (क्योंकि, किनभने, किनकि), finally (आखिरकार, अन्ततः, अन्त्यमा), realised (एहसास, थाहा पायो).
 */
const PAYOFF = /\b(because|finally|turns out|instead|realized|won|discovered|solved)\b|क्योंकि|किनभने|किनकि|आखिरकार|अन्ततः|अन्त्यमा|एहसास|थाहा पायो|\b(?:porque|finalmente|acabou que|em vez disso|percebi|ganhei|ganhou|descobri|resolvi)(?![a-zà-ÿ])/i;
import {
  AUTO_CLIP_LENGTHS, CLIP_LENGTH_CEILING_SEC, clipLengthsFor, longestClipSec, creativeSignalsFor, ruleCategory, ruleReactionScore, ruleReason, DEFAULT_SCORE_WEIGHTS, durationFitScore, engagementFromLearned, evaluateClipCompliance,
  EXPLORATION_LEVELS, EXPLORATION_SD, fatigueOf, HIGHLIGHT_CATEGORIES, MATCH_STYLE_ID, parseCreativeSignals, parseRunStyle, planFor, planPriorityBoost, thompsonOrder, TOTAL_VALUE_WEIGHTS, totalValue,
  type ExplorationLevel, type RecentClip,
  weightedScore, type CaptionStyleId, type ClipLengths, type ScoreDimension, type ScoreWeights,
} from '@clip-network/shared';
import { ensureCurrentBillingPeriod, lapsedClipCeiling, refundClipQuota, reserveClipQuota } from '../../billing-period.js';
import { isCreatorPlatformUrl } from '../../integrations/source-connector.js';
import { validatePostForPlatform } from '../../integrations/publishing.js';
import { buildSourceBundlePrefix, createPresignedS3Url, type S3StorageConfig } from '../../integrations/storage.js';
import type { AnalysisOutcome, AnalysisRequest, DraftMoment } from './recording-analysis.js';
import { UnreadableMediaError } from './media-errors.js';
import { completeStory, dropNearDuplicates, extendForContext, storySpans, hookStrength, shiftCue, spokenText, opensDependent, trimFillerEdges, usableModelTitle, withFlow } from './clip-context.js';
import { momentTitle, speechTitle, tellingWords } from './clip-titles.js';
import { clipTrends, creatorTrends, postCaption, type ClipTrends } from '../trends/index.js';
import { autoPublishAllowed, publishClipPost, rankPostsForPublishing } from '../distribution/publish-clip.js';
import { allowedPlatforms } from '../distribution/campaign-limits.js';
import { MAX_LOCAL_REFINES, withoutMadeOverlaps } from './first-pass.js';
import { validReplay, viewerInterest, type ReplaySlice } from './viewer-interest.js';
import { finalPassChargeSec } from './live-windows.js';
import { clipCaptionCacheKey, clipLanguage, clipSpeechCues, finalCaptionModel, MAX_RENDER_ATTEMPTS, MAX_SOURCE_BYTES, MAX_UPLOAD_BYTES, refreshSourceStatus, RENDER_LEASE_MS, renderStoredClip, seedClipCaptions } from './render-clip.js';

export interface SourceTranscript {
  durationSec: number;
  chunkSeconds?: number;
  beats?: number[];
  /** Loud audio moments (crowd, reactions, impacts) in recording seconds. */
  peaks?: number[];
  /** Hard scene changes in recording seconds, used to snap action cuts. */
  scenes?: number[];
  cues: TimedSpeechCue[];
  highlight?: { startSec: number; endSec: number };
  /** Platform recording URL. When set, clips render from sections of it instead of stored media. */
  mediaUrl?: string;
  /** Candidates already selected and refined during analysis. */
  highlights?: SelectedHighlight[];
  /** Silences measured on the audio, so clip edges land in real pauses (padToPauses). */
  pauses?: AudioPause[];
  /** How often viewers replayed each stretch (YouTube), and where they reacted (chat bursts, clips they made). */
  replay?: ReplaySlice[];
  reactions?: number[];
  /** Only this part of the recording was analysed (a pasted replay longer than the plan allows). */
  segment?: { startSec: number; endSec: number };
  /** Clips this part may get: its share of the whole recording's (never stored). Without it, what its length gives. */
  slots?: number;
  /** Where the words came from: the platform's captions or a local transcription. */
  source?: 'CAPTIONS' | 'WHISPER';
  /** What later steps need from the analysis: who ranked the moments, and the recording's language (clipLanguage). */
  cost?: { rankedBy?: string; detectedLanguage?: string };
}

/** Clip slots per seconds analysed; in @clip-network/shared so a run's preview counts the same. */
export { clipSlots } from '@clip-network/shared';
import { recordingLanguage } from '@clip-network/shared';
import { clipSlots } from '@clip-network/shared';
import { coveredSec, isIn, LONGEST_PART_SEC, mergeParts, nextPart, parseRunParts, partsOf, type Span } from './run-parts.js';

/**
 * How many clips a recording gets (clipSlots). For a part of a recording that is the part's length, not the whole
 * recording's (a 20-minute part of a 5-hour broadcast once got 23 clips and used a Free plan's month of clips).
 */
export function clipBudget(manifest: Pick<SourceTranscript, 'durationSec' | 'segment' | 'slots'>) {
  if (manifest.slots) return manifest.slots;
  const analysedSec = manifest.segment ? manifest.segment.endSec - manifest.segment.startSec : manifest.durationSec;
  return clipSlots(analysedSec);
}

export function parseTranscript(raw: unknown): SourceTranscript {
  const { durationSec, cues, highlight, chunkSeconds, beats, peaks, scenes, mediaUrl, highlights, pauses, replay, reactions, segment, source, cost } = (raw ?? {}) as Partial<SourceTranscript>;
  if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0 ||
    !Array.isArray(cues) || cues.length > 100000) {
    throw new Error('Invalid source transcript');
  }
  if (pauses !== undefined && (!Array.isArray(pauses) || pauses.length > 200000 || pauses.some(p =>
    !p || !Number.isFinite(p.startSec) || !Number.isFinite(p.endSec) || p.startSec < 0 || p.endSec < p.startSec || p.endSec > durationSec + 1))) {
    throw new Error('Invalid recording pauses');
  }

  let previousEnd = 0;
  for (const cue of cues) {
    if (!cue || !Number.isFinite(cue.startSec) || !Number.isFinite(cue.endSec) ||
      cue.startSec < previousEnd || cue.endSec <= cue.startSec || cue.endSec > durationSec ||
      typeof cue.text !== 'string' || !cue.text.trim() || cue.text.length > 1000 ||
      (cue.speaker !== undefined && (typeof cue.speaker !== 'string' || cue.speaker.length > 32))) {
      throw new Error('Invalid timed speech cue');
    }
    previousEnd = cue.endSec;
  }
  if (highlight !== undefined && (!highlight || !Number.isFinite(highlight.startSec) ||
    !Number.isFinite(highlight.endSec) || highlight.startSec < 0 || highlight.endSec > durationSec ||
    highlight.endSec - highlight.startSec < 12 || highlight.endSec - highlight.startSec > 60 ||
    !cues.some((cue) => cue.startSec >= highlight.startSec && cue.endSec <= highlight.endSec) ||
    cues.some((cue) => (cue.startSec < highlight.startSec && cue.endSec > highlight.startSec) ||
      (cue.startSec < highlight.endSec && cue.endSec > highlight.endSec)))) {
    throw new Error('Invalid highlight range or a cut intersects speech');
  }
  if (chunkSeconds !== undefined && chunkSeconds !== 120) throw new Error("Invalid recording chunk size");
  const times = (value: unknown) => value === undefined || (Array.isArray(value) && value.length <= 200000 &&
    value.every(t => typeof t === 'number' && Number.isFinite(t) && t >= 0 && t <= durationSec));
  if (!times(beats) || !times(peaks) || !times(scenes)) throw new Error("Invalid recording beats");
  if (mediaUrl !== undefined && (typeof mediaUrl !== 'string' || !/^https:\/\//.test(mediaUrl) || mediaUrl.length > 500)) {
    throw new Error('Invalid recording URL');
  }
  if (highlights !== undefined && (!Array.isArray(highlights) || highlights.length > 500 || highlights.some(h =>
    !h || !Number.isFinite(h.startSec) || !Number.isFinite(h.endSec) || h.startSec < 0 || h.endSec > durationSec ||
    // Longer presets and the discovery cascade make clips up to the length ceiling, plus the pauses padded at either edge.
    h.endSec - h.startSec < 5 || h.endSec - h.startSec > CLIP_LENGTH_CEILING_SEC + 2 || typeof h.transcript !== 'string' || !Array.isArray(h.cues) ||
    !['CONVERSATION', 'GAMEPLAY', 'COMMENTARY'].includes(h.contentType) ||
    h.cues.some(c => !c || typeof c.text !== 'string' || !Number.isFinite(c.startSec) || !Number.isFinite(c.endSec))))) {
    throw new Error('Invalid selected highlights');
  }
  // Kept, or the words analysis timed are stored under a language the render never looks for (prepareMoments).
  const kept = { ...(typeof cost?.rankedBy === 'string' ? { rankedBy: cost.rankedBy } : {}), ...(typeof cost?.detectedLanguage === 'string' ? { detectedLanguage: cost.detectedLanguage } : {}) };
  return {
    ...(source === 'CAPTIONS' || source === 'WHISPER' ? { source } : {}), ...(Object.keys(kept).length ? { cost: kept } : {}),
    durationSec, cues, ...(beats ? { beats } : {}), ...(peaks ? { peaks } : {}), ...(scenes ? { scenes } : {}),
    ...(chunkSeconds ? { chunkSeconds } : {}), ...(highlight ? { highlight } : {}),
    ...(mediaUrl ? { mediaUrl } : {}), ...(highlights ? { highlights } : {}), ...(pauses ? { pauses } : {}),
    // Helpful, never required: a damaged signal is left out rather than failing the recording.
    ...(validReplay(replay, durationSec) && replay.length ? { replay } : {}),
    ...(reactions !== undefined && times(reactions) && reactions.length ? { reactions } : {}),
    ...(segment && Number.isFinite(segment.startSec) && Number.isFinite(segment.endSec) && segment.endSec > segment.startSec &&
      segment.startSec >= 0 && segment.endSec <= durationSec + 1 ? { segment: { startSec: segment.startSec, endSec: segment.endSec } } : {}),
  };
}

export interface SpeakerTurn { start: number; end: number; speaker: string }

/** Merge consecutive cues from the same diarized voice into turns. Unlabelled cues are skipped. */
export function speakerTurns(cues: readonly TimedSpeechCue[], originSec = 0): SpeakerTurn[] {
  const turns: SpeakerTurn[] = [];
  for (const cue of cues) {
    if (!cue.speaker) continue;
    const last = turns.at(-1);
    const ms = (sec: number) => Math.round((sec - originSec) * 1000) / 1000;
    if (last && last.speaker === cue.speaker) last.end = ms(cue.endSec);
    else turns.push({ start: ms(cue.startSec), end: ms(cue.endSec), speaker: cue.speaker });
  }
  return turns;
}

/**
 * Show furniture, not moments: greetings, guest introductions, thank-yous, sign-offs and calls to
 * subscribe. They read as tidy self-contained exchanges, so without a penalty they win on structure.
 */
const BOILERPLATE = /\b(thanks? (so much |again |you )?(for (joining|watching|having|coming)|everyone)|welcome (back|to)|joining (me|us) (today|now)|pleasure to be here|subscribe|that'?s all (for|we)|see you (next|soon)|until next time|stay tuned|like and share)\b|\b(?:obrigad[oa] (?:por (?:assistir|participar|vir)|a todos|gente)|bem-vindos? (?:de volta|ao)|um prazer estar aqui|se inscreve|se inscreva|inscreva-se|por hoje [ée] s[óo]|até o próximo|até a próxima|deixa (?:o )?(?:seu )?like)(?![a-zà-ÿ])/i;

/** Small talk between people meeting or parting: polite, and nothing happens in it. */
const SMALL_TALK = /\b(?:(?:nice|good|great|pleasure) (?:to meet|meeting) (?:you|y'?all)|how'?s it going|how are you(?: doing)?|thank you[.,!\s>]+thank you|(?:thanks?|thank you)[.,!\s>]+(?:so much[.,!\s>]+)?(?:for )?having (?:me|us))\b/i;

/**
 * A paid read or a request to the audience. Viewers skip past these, and the replay graph is high right after them, so
 * they must not win on it: such a stretch is never a clip.
 */
const PROMOTION = /\b(?:link (?:is )?in (?:the |my |our )?(?:description|bio)|links? (?:is |are )?(?:down )?below|(?:sponsored|brought to you|presented|powered) by|(?:today'?s|our|this (?:video|episode)'?s?|styling|title) (?:sponsor|partner)|partner for this (?:episode|video)|(?:use|with) (?:my |our |the |promo |discount )?code [A-Z0-9]{3,}|let (?:me|us) know in the comments|(?:watch|enjoy) (?:this|the) (?:full )?(?:episode|show|podcast)|(?:hit|press|smash) the (?:bell|like|subscribe))\b/i;
export const isPromotion = (text: string) => PROMOTION.test(text);

/** A pause at least this long after a finished sentence ends the thought (automatic length only). */
export const NATURAL_END_PAUSE_SEC = 1.2;
/** A pause at least this long after a line lets a short punchy moment stop before the usual minimum. */
export const PUNCH_PAUSE_SEC = 1.8;

/** Measured silences and loud moments that help decide where a moment ends. */
export interface MomentSignals {
  peaks?: readonly number[] | undefined;
  pauses?: readonly AudioPause[] | undefined;
  /** Rank a stretch earns from what the recording's own viewers did (viewer-interest.ts). */
  interest?: ((startSec: number, endSec: number) => number) | undefined;
}

/**
 * Sorted copies of the pauses and peaks, made once per array. A long stream can carry hundreds of thousands of
 * measured pauses, and the window search asks about them many times per region, so each question must be a
 * binary search rather than a scan.
 */
const NO_PAUSES: readonly AudioPause[] = [];
const NO_PEAKS: readonly number[] = [];
const sortedPausesCache = new WeakMap<readonly AudioPause[], readonly AudioPause[]>();
const sortedPeaksCache = new WeakMap<readonly number[], readonly number[]>();
function sortedPauses(pauses: readonly AudioPause[]) {
  let sorted = sortedPausesCache.get(pauses);
  if (!sorted) {
    sorted = [...pauses].sort((a, b) => a.endSec - b.endSec);
    sortedPausesCache.set(pauses, sorted);
  }
  return sorted;
}
function sortedPeaks(peaks: readonly number[]) {
  let sorted = sortedPeaksCache.get(peaks);
  if (!sorted) {
    sorted = [...peaks].sort((a, b) => a - b);
    sortedPeaksCache.set(peaks, sorted);
  }
  return sorted;
}

/** Index of the first item for which `atOrAfter` holds, in a list sorted so that it turns true once and stays true. */
function firstIndex<T>(items: readonly T[], atOrAfter: (item: T) => boolean) {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (atOrAfter(items[mid]!)) high = mid;
    else low = mid + 1;
  }
  return low;
}

/** Whether a peak falls in [fromSec, toSec]; `peaks` sorted by time. */
function hasPeakIn(peaks: readonly number[], fromSec: number, toSec: number) {
  const at = peaks[firstIndex(peaks, (t) => t >= fromSec)];
  return at !== undefined && at <= toSec;
}

/**
 * How long the speaker is silent between `cue` and `next`: the gap between the cues, or a longer measured
 * pause around the end of `cue` (caption times can run into a real pause and hide it). `pauses` must be sorted
 * by end time (sortedPauses); measured silences do not overlap, so they are then in start order too.
 */
function pauseBetween(cue: TimedSpeechCue, next: TimedSpeechCue | undefined, pauses: readonly AudioPause[]) {
  if (!next) return Number.POSITIVE_INFINITY;
  const gap = next.startSec - cue.endSec;
  let measured = 0;
  for (let i = firstIndex(pauses, (p) => p.endSec >= cue.endSec - 0.3); i < pauses.length; i++) {
    const p = pauses[i]!;
    if (p.startSec > cue.endSec + 0.3) break;
    if (p.startSec < next.startSec + 0.3) measured = Math.max(measured, p.endSec - p.startSec);
  }
  return Math.max(gap, measured);
}

/**
 * pauseBetween, remembered per line: selectHighlights searches the same lines again in every region left after a
 * pick, so each line's pause is measured once per set of pauses.
 */
const pauseAfterCache = new WeakMap<readonly AudioPause[], WeakMap<TimedSpeechCue, { next: TimedSpeechCue | undefined; sec: number }>>();
function cachedPauseBetween(cue: TimedSpeechCue, next: TimedSpeechCue | undefined, pauses: readonly AudioPause[]) {
  let byCue = pauseAfterCache.get(pauses);
  if (!byCue) {
    byCue = new WeakMap();
    pauseAfterCache.set(pauses, byCue);
  }
  const known = byCue.get(cue);
  if (known && known.next === next) return known.sec;
  const sec = pauseBetween(cue, next, pauses);
  byCue.set(cue, { next, sec });
  return sec;
}

/** Remembered per line: the same lines are searched again in every region left after a pick. */
const furnitureCache = new WeakMap<TimedSpeechCue, { previous: TimedSpeechCue | undefined; promotion: boolean; promotionJoined: boolean; smallTalk: boolean; smallTalkJoined: boolean }>();
function furnitureOf(cue: TimedSpeechCue, previous: TimedSpeechCue | undefined) {
  const known = furnitureCache.get(cue);
  if (known && known.previous === previous) return known;
  const joined = previous ? `${previous.text.trim()} ${cue.text.trim()}` : cue.text;
  const found = { previous, promotion: isPromotion(cue.text), promotionJoined: isPromotion(joined), smallTalk: SMALL_TALK.test(cue.text), smallTalkJoined: SMALL_TALK.test(joined) };
  furnitureCache.set(cue, found);
  return found;
}

export function selectHighlight(cues: readonly TimedSpeechCue[], score: (transcript: string) => number, beats: readonly number[] = [],
  durationSec?: number, lengths: ClipLengths = AUTO_CLIP_LENGTHS, signals: MomentSignals = {}) {
  // With the automatic preset the clip ends where its moment ends rather than near targetSec (see naturalLength).
  const natural = lengths.naturalLength;
  const peaks = natural ? sortedPeaks(signals.peaks ?? NO_PEAKS) : [];
  // Worked out once per line: how long the silence after it is, and whether it can end a moment there (a finished
  // sentence, then a real pause, and a next line that does not lean back on it with "And then...", "So...").
  const pauses = natural ? sortedPauses(signals.pauses ?? NO_PAUSES) : [];
  const pauseAfter = natural ? cues.map((cue, i) => cachedPauseBetween(cue, cues[i + 1], pauses)) : [];
  const endsMoment = natural ? cues.map((cue, i) => SENTENCE_END.test(cue.text.trim()) && pauseAfter[i]! >= NATURAL_END_PAUSE_SEC &&
    !(cues[i + 1] && opensDependent(cues[i + 1]!.text))) : [];
  // Longer clips need room for more transcript lines.
  const maxCues = Math.max(40, Math.ceil(Math.max(lengths.questionMaxSec, natural?.longestSec ?? 0) * 1.2));
  let best: { startSec: number; endSec: number; transcript: string; cues: TimedSpeechCue[]; rank: number } | undefined;
  // Worked out once per line, alone and with the line before it (a phrase can run over a line break).
  const furniture = cues.map((cue, i) => furnitureOf(cue, cues[i - 1]));
  const hasCapitalization = cues.some(part => /^[A-Z]/.test(part.text.trim()));
  for (const [index, first] of cues.entries()) {
    // Openings that can never make a clip: a lower-case start (mid-sentence) or an answer whose question is cut.
    if (/^[a-z]/.test(first.text.trim()) && hasCapitalization) continue;
    const previousText = cues[index - 1]?.text.trim() ?? '';
    if (/[?]$/.test(previousText) && first.startSec - cues[index - 1]!.endSec < 2) continue;
    const opensThought = index === 0 || SENTENCE_END.test(previousText);
    // The first seconds decide whether anyone keeps watching. Read once per opening, from its first few lines only.
    const hook = Math.round(hookStrength(cues.slice(index, index + 4).map((cue) => cue.text.trim()).join(' ')) * 8);
    const window: TimedSpeechCue[] = [];
    // The window's text, word counts and speaker turns grow with it, so each step costs only the new line.
    let transcript = '';
    let wordCount = 0;
    const distinct = new Set<string>();
    let turns = 0;
    let lastSpeaker: string | undefined;
    let smallTalk = false;
    // End time of the last question asked in this window. Transcribers split speech into short
    // lines, so a question is rarely a single line that also opens the window.
    let questionEndSec: number | undefined;
    let target = lengths.targetSec;
    let crossedEnds = 0;
    for (let i = index; i < cues.length; i++) {
      const cue = cues[i]!;
      const duration = cue.endSec - first.startSec;
      const previous = window.at(-1);
      // An answer that depends on an early question may run longer than a standalone remark.
      const earlyQuestion = questionEndSec !== undefined && questionEndSec - first.startSec <= 15;
      const cap = natural ? natural.longestSec : earlyQuestion ? lengths.questionMaxSec : lengths.maxSec;
      target = earlyQuestion ? lengths.questionTargetSec : lengths.targetSec;
      if (duration > cap || window.length === maxCues || (previous && cue.startSec - previous.endSec > 4)) break;
      // A window that reaches a paid read is no clip, and neither is any longer one from the same opening.
      if (i === index ? furniture[i]!.promotion : furniture[i]!.promotionJoined) break;
      smallTalk ||= i === index ? furniture[i]!.smallTalk : furniture[i]!.smallTalkJoined;
      window.push(cue);
      const text = cue.text.trim();
      transcript = transcript ? `${transcript} ${text}` : text;
      for (const word of text.match(WORD) ?? []) { wordCount++; distinct.add(word.toLowerCase()); }
      if (cue.speaker && cue.speaker !== lastSpeaker) { turns++; lastSpeaker = cue.speaker; }
      // Stepping over a finished thought into a new one (a natural end too short to be a clip by itself) joins
      // two moments; it is allowed, but costs rank so a window holding one whole moment wins.
      if (natural && i > index && endsMoment[i - 1]) crossedEnds++;
      if (/\?["')\]]?$/.test(text)) questionEndSec = cue.endSec;
      if (duration < (natural ? natural.shortestSec : lengths.minSec)) continue;

      // The automatic length: a natural end is where the moment ends, so it costs nothing however long it is.
      // Anywhere else the window still aims near the target, a little behind a natural end.
      const naturalEnd = !!natural && endsMoment[i]!;
      if (natural && duration < lengths.minSec) {
        // Shorter than usual only for a punchy moment: a line followed by a long pause, or a loud reaction in it.
        // A natural end that is too short and not punchy does not stop the window: the moment may go on.
        const punchy = naturalEnd && (pauseAfter[i]! >= PUNCH_PAUSE_SEC || hasPeakIn(peaks, first.startSec, cue.endSec + 1));
        if (!punchy) continue;
      }
      consider: {
        // The cheap checks come first; the score (a compliance check of the whole text) only for windows that pass.
        const distinctWords = distinct.size;
        if (distinctWords < 12 || distinctWords / wordCount < 0.45) break consider;
        const closesThought = SENTENCE_END.test(text);
        if (!closesThought && cues[i+1] && cues[i+1]!.startSec - cue.endSec < 0.6) break consider;
        if (/[?]$/.test(text)) break consider;
        const quality = score(transcript);
        if (!quality) break consider;
        const questionAnswer = questionEndSec !== undefined;
        // A real back-and-forth between voices reads as a self-contained exchange.
        const exchange = turns > 1;
        const next = cues[i + 1];
        const continuesAtOnce = !!next && next.startSec - cue.endSec < 1;
        // Ending right after a short answer while speech carries on usually cuts off the real answer.
        const answerCutShort = questionEndSec !== undefined && continuesAtOnce && cue.endSec - questionEndSec < 20;
        // Ending while the same voice keeps talking cuts the speaker off mid-turn.
        const midTurn = continuesAtOnce && !!cue.speaker && next!.speaker === cue.speaker;
        const payoff = PAYOFF.test(transcript);
        const beat = beats.some(t => t >= first.startSec && t <= cue.endSec);
        const boilerplate = BOILERPLATE.test(transcript) || smallTalk;
        // Openings and closings of a recording are mostly intros and sign-offs.
        const atEdge = durationSec !== undefined && (first.startSec < durationSec * 0.05 || cue.endSec > durationSec * 0.95);
        const lengthCost = (naturalEnd ? 0 : (natural ? 8 : 0) + Math.abs(duration - target)) + crossedEnds * 10;
        const rank = (opensThought ? 6 : -8) + (closesThought ? 8 : -12) +
          (questionAnswer ? 5 : 0) + (exchange ? 4 : 0) - (answerCutShort ? 12 : 0) - (midTurn ? 10 : 0) + (payoff ? 5 : 0) + (beat ? 5 : 0) +
          quality + Math.min(24, distinctWords) - lengthCost - (boilerplate ? 20 : 0) - (atEdge ? 8 : 0) + hook +
          // People jump to the start of the talk and to the goodbyes; that says nothing for a greeting there.
          (boilerplate ? Math.min(0, signals.interest?.(first.startSec, cue.endSec) ?? 0) : signals.interest?.(first.startSec, cue.endSec) ?? 0);
        if (!best || rank > best.rank) {
          best = {
            startSec: first.startSec, endSec: cue.endSec, transcript, rank,
            cues: window.map((part) => shiftCue(part, -first.startSec)),
          };
        }
      }
      // The first natural end is where this opening's moment stops, whether or not the window ending there was
      // worth keeping: speech after it belongs to another moment.
      if (naturalEnd) break;
    }
  }
  return best;
}

export type SegmentContentType = 'CONVERSATION' | 'GAMEPLAY' | 'COMMENTARY';

export interface SelectedHighlight {
  startSec: number;
  endSec: number;
  transcript: string;
  cues: TimedSpeechCue[];
  rank: number;
  contentType: SegmentContentType;
  /** Model scores per quality (0-100), when a model ranked the moment. */
  scores?: Partial<Record<ScoreDimension, number>>;
  /** Kind of moment, when a model ranked it. */
  category?: string;
  /** The model's short reason for picking it. */
  reason?: string;
  /** A short title for the clip, when the model wrote one. */
  title?: string;
  /** Why each headline grade is what it is: the model's words, and the computed flow check. */
  reasons?: HighlightReasons;
  /** The last flow check (withFlow), so checking again replaces it instead of stacking. */
  flow?: { score: number; penalty: number; model?: number };
  /** Precise speech around a refined moment, in recording seconds with word times, and the whisper model that heard it. */
  speech?: TimedSpeechCue[];
  speechModel?: string;
  /** The stretch `speech` holds every word of, in recording seconds: wider than the moment. Older analyses: the moment itself. */
  speechSpan?: { startSec: number; endSec: number };
}

export interface HighlightReasons {
  hook?: string; flow?: string; value?: string; trend?: string;
  /** Set when the moment grew to its whole story (completeStory). */
  story?: string;
  /** The computed edge check behind the flow grade: setup at the start, a finished thought at the end. */
  flowCheck?: string;
}

function speechSeconds(cues: readonly TimedSpeechCue[], startSec: number, endSec: number) {
  return cues.reduce((sum, cue) => sum + Math.max(0, Math.min(endSec, cue.endSec) - Math.max(startSec, cue.startSec)), 0);
}

/** Label one stretch of a recording so streams can move between talk, play and narration. */
export function classifySegment(cues: readonly TimedSpeechCue[], startSec: number, endSec: number,
  peaks: readonly number[] = []): SegmentContentType {
  const length = Math.max(0.001, endSec - startSec);
  const inside = cues.filter(cue => cue.endSec > startSec && cue.startSec < endSec);
  const speechRatio = speechSeconds(inside, startSec, endSec) / length;
  const peakCount = peaks.filter(t => t >= startSec && t <= endSec).length;
  if (speechRatio < 0.4 && peakCount > 0) return 'GAMEPLAY';
  if (speechRatio < 0.25) return 'GAMEPLAY';
  const questions = inside.filter(cue => /\?["')\]]?$/.test(cue.text.trim())).length;
  const voices = new Set(inside.flatMap(cue => (cue.speaker ? [cue.speaker] : []))).size;
  return questions > 0 || voices > 1 ? 'CONVERSATION' : 'COMMENTARY';
}

function relativeCues(cues: readonly TimedSpeechCue[], startSec: number, endSec: number) {
  return cues.filter(cue => cue.startSec >= startSec && cue.endSec <= endSec)
    .map(cue => shiftCue(cue, -startSec));
}

/**
 * Build setup-action-reaction windows around loud moments where speech is sparse.
 * Cuts never land inside a spoken phrase, and prefer a nearby scene change.
 */
export function selectActionMoments(manifest: Pick<SourceTranscript, 'durationSec' | 'cues' | 'peaks' | 'scenes'>,
  score: (text: string) => number, lengths: ClipLengths = AUTO_CLIP_LENGTHS, interest?: MomentSignals['interest']): SelectedHighlight[] {
  // Setup before the loud moment and reaction after it; longer clips keep more of both.
  const lead = lengths.targetSec <= AUTO_CLIP_LENGTHS.targetSec ? 10 : lengths.targetSec * 0.55;
  const tail = lengths.targetSec <= AUTO_CLIP_LENGTHS.targetSec ? 8 : lengths.targetSec * 0.45;
  const { cues, durationSec } = manifest;
  const peaks = [...(manifest.peaks ?? [])].sort((a, b) => a - b);
  const scenes = manifest.scenes ?? [];
  const moments: SelectedHighlight[] = [];
  const straddling = (t: number) => cues.find(cue => cue.startSec < t && cue.endSec > t);
  for (const peak of peaks) {
    let startSec = Math.max(0, peak - lead);
    let endSec = Math.min(durationSec, peak + tail);
    const scene = scenes.filter(t => t <= startSec && t >= startSec - 3).at(-1);
    if (scene !== undefined && !straddling(scene)) startSec = scene;
    const openCue = straddling(startSec);
    if (openCue) startSec = openCue.startSec;
    const closeCue = straddling(endSec);
    if (closeCue) endSec = closeCue.endSec - peak <= 20 ? closeCue.endSec : closeCue.startSec;
    endSec = Math.min(durationSec, endSec);
    if (endSec - startSec < lengths.actionMinSec || endSec - startSec > lengths.actionMaxSec) continue;
    if (classifySegment(cues, startSec, endSec, peaks) !== 'GAMEPLAY') continue;
    const windowCues = relativeCues(cues, startSec, endSec);
    const transcript = spokenText(windowCues);
    const quality = score(transcript);
    if (!quality) continue;
    const density = peaks.filter(t => t >= startSec && t <= endSec).length;
    const reaction = cues.some(cue => cue.startSec >= peak && cue.startSec <= endSec);
    moments.push({
      startSec, endSec, transcript, cues: windowCues, contentType: 'GAMEPLAY',
      rank: 10 + Math.min(5, density) * 3 + (reaction ? 6 : 0) + Math.min(10, quality / 10) - Math.abs(endSec - startSec - lengths.targetSec) / 2 +
        (interest?.(startSec, endSec) ?? 0),
    });
  }
  return moments;
}

/** Silence kept before the first word. Much less and a clip seems to start mid-motion ("fast-forwarded"). */
export const CLIP_LEAD_IN_SEC = 0.5;
/** Silence kept after the last word, so the line lands before the cut. */
export const CLIP_TAIL_SEC = 0.5;
/** Distance kept from the neighbouring phrase, whose caption times can run into the pause. */
const NEIGHBOUR_GUARD_SEC = 0.08;
/** How far a clip edge may sit from a measured pause and still belong to it (caption times drift). */
const PAUSE_MATCH_SEC = 0.2;

/** A stretch of silence measured on the audio (silencedetect), in recording seconds. */
export interface AudioPause { startSec: number; endSec: number }

/**
 * The latest end within `maxSec` of `startSec` that does not cut a line: when the clip would run past the limit,
 * it ends after the last of its lines that still fits (a hard cut at the limit landed mid-word). `endSec` when it fits.
 */
function fitEnd(candidate: SelectedHighlight, startSec: number, maxSec: number, endSec: number) {
  const limit = startSec + maxSec;
  if (endSec <= limit) return endSec;
  const lastFitting = candidate.cues.filter(cue => candidate.startSec + cue.endSec <= limit).at(-1);
  return lastFitting && candidate.startSec + lastFitting.endSec > startSec + 1 ? candidate.startSec + lastFitting.endSec : limit;
}

/**
 * Leave a natural pause on either side without reaching into the neighbouring phrase: up to
 * CLIP_LEAD_IN_SEC before the first word and CLIP_TAIL_SEC after the last one.
 *
 * Measured `pauses` decide where speech really is. Caption and cue times are estimates that can run
 * into the pause, so a clip cut by them alone may open on the tail of the previous sentence or the
 * first syllable of its own, which plays as a jump. With pauses, the cut always lands inside real
 * silence: the opening pause (or as much of it as there is) and the closing one. A speaker who did
 * not pause at all gets a cut right at the word. Without pauses, the cue gaps are used.
 */
export function padToPauses(candidate: SelectedHighlight, cues: readonly TimedSpeechCue[], durationSec: number,
  pauses: readonly AudioPause[] = [], maxSec = AUTO_CLIP_LENGTHS.padMaxSec): SelectedHighlight {
  let startSec: number;
  let endSec: number;
  if (pauses.length) {
    const near = (t: number) => pauses.find(p => p.startSec <= t + PAUSE_MATCH_SEC && p.endSec >= t - PAUSE_MATCH_SEC);
    const opening = near(candidate.startSec);
    const closing = near(candidate.endSec);
    // Speech starts where the opening pause ends (the cue may say a little earlier or later).
    const firstWord = opening ? opening.endSec : candidate.startSec;
    const lastWord = closing ? closing.startSec : candidate.endSec;
    startSec = opening ? Math.max(opening.startSec + Math.min(NEIGHBOUR_GUARD_SEC, (opening.endSec - opening.startSec) / 2),
      firstWord - CLIP_LEAD_IN_SEC) : candidate.startSec;
    endSec = closing ? Math.min(closing.endSec - Math.min(NEIGHBOUR_GUARD_SEC, (closing.endSec - closing.startSec) / 2),
      lastWord + CLIP_TAIL_SEC) : candidate.endSec;
    startSec = Math.max(0, startSec);
    endSec = Math.min(durationSec, Math.max(endSec, startSec + 1), fitEnd(candidate, startSec, maxSec, endSec));
  } else {
    const before = cues.filter(cue => cue.endSec <= candidate.startSec).at(-1)?.endSec ?? 0;
    const after = cues.find(cue => cue.startSec >= candidate.endSec)?.startSec ?? durationSec;
    startSec = Math.max(0, candidate.startSec - CLIP_LEAD_IN_SEC,
      Math.min(candidate.startSec, before + NEIGHBOUR_GUARD_SEC));
    endSec = Math.min(durationSec, candidate.endSec + CLIP_TAIL_SEC,
      Math.max(candidate.endSec, after - NEIGHBOUR_GUARD_SEC), fitEnd(candidate, startSec, maxSec, durationSec));
  }
  return {
    ...candidate, startSec, endSec,
    cues: candidate.cues.map(cue => shiftCue(cue, candidate.startSec - startSec)),
  };
}

/**
 * A sound effect must mark a specific beat and never sit on top of dialogue. Conversations get none
 * unless an audio peak lands in a pause.
 */
export function pickSfxBeat(manifest: Pick<SourceTranscript, 'beats' | 'peaks' | 'cues'>,
  highlight: { startSec: number; endSec: number }) {
  const moments = manifest.peaks ?? manifest.beats ?? [];
  return moments.find(t => t > highlight.startSec + 0.5 && t < highlight.endSec - 0.5 &&
    !manifest.cues.some(cue => cue.startSec - 0.3 < t && cue.endSec + 0.3 > t));
}

function wordsOf(text: string) {
  return new Set(text.toLowerCase().match(WORD) ?? []);
}

/** Picks allowed to start close together (selectHighlights). */
export const CROWD_SEC = 300;
export const CROWD_MAX = 2;

/**
 * Pick self-contained moments across the whole recording. The slots (clipBudget) are a ceiling, never a quota:
 * weak, overlapping and repeated moments are dropped.
 */
export function selectHighlights(manifest: SourceTranscript, score: (text: string) => number,
  limit = clipBudget(manifest), lengths: ClipLengths = AUTO_CLIP_LENGTHS, interest = viewerInterest(manifest)): SelectedHighlight[] {
  const peaks = manifest.peaks ?? [];
  const signals: MomentSignals = { peaks, pauses: manifest.pauses, interest };
  const label = (candidate: NonNullable<ReturnType<typeof selectHighlight>>): SelectedHighlight => ({
    ...candidate, contentType: classifySegment(manifest.cues, candidate.startSec, candidate.endSec, peaks),
  });
  // Search the full timeline. After each pick, search the remaining spans on either side of it.
  const regions: TimedSpeechCue[][] = manifest.cues.length ? [[...manifest.cues]] : [];
  const candidates: SelectedHighlight[] = selectActionMoments(manifest, score, lengths, signals.interest);
  const speechPicks = new Set<SelectedHighlight>();
  const addSpeech = (pick: ReturnType<typeof selectHighlight>) => {
    if (!pick) return;
    const labelled = label(pick);
    speechPicks.add(labelled);
    candidates.push(labelled);
  };
  if (regions[0]) addSpeech(selectHighlight(regions[0], score, manifest.beats, manifest.durationSec, lengths, signals));

  const selected: SelectedHighlight[] = [];
  while (candidates.length && selected.length < limit) {
    candidates.sort((a, b) => b.rank - a.rank || a.startSec - b.startSec);
    const candidate = candidates.shift()!;
    const words = wordsOf(candidate.transcript);
    const overlapsTime = selected.some(other => candidate.startSec < other.endSec && other.startSec < candidate.endSec);
    const repeats = words.size > 0 && selected.some(other => {
      const unique = wordsOf(other.transcript);
      const shared = [...unique].filter(word => words.has(word)).length;
      return shared / Math.max(words.size, unique.size) > 0.75;
    });
    // Spread across the recording: at most CROWD_MAX picks start within CROWD_SEC of each other. On a long podcast the
    // best-scored windows bunched up (four of twelve clips inside four minutes) while whole topics went unclipped.
    const crowded = selected.filter(other => Math.abs(other.startSec - candidate.startSec) < CROWD_SEC).length >= CROWD_MAX;
    if (!overlapsTime && !repeats && !crowded) selected.push(candidate);
    // Action windows come from audio peaks, not from a speech region, so they never split one.
    if (!speechPicks.has(candidate)) continue;

    const region = regions.find(part => part[0]!.startSec <= candidate.startSec && part.at(-1)!.endSec >= candidate.startSec);
    if (!region) continue;
    regions.splice(regions.indexOf(region), 1);
    for (const rest of [region.filter(cue => cue.endSec <= candidate.startSec), region.filter(cue => cue.startSec >= candidate.endSec)]) {
      if (!rest.length) continue;
      regions.push(rest);
      addSpeech(selectHighlight(rest, score, manifest.beats, manifest.durationSec, lengths, signals));
    }
  }
  // Each pick reaches back to its setup and on to its payoff (never into a neighbour), then gets real pauses
  // at its edges and its flow grade.
  const ordered = selected.sort((a, b) => a.startSec - b.startSec);
  // The automatic preset lets a moment grow to its whole story (completeStory); fixed presets keep their range.
  const storySec = lengths.naturalLength?.storySec;
  const stories = storySec ? storySpans(manifest.cues) : [];
  const longest = longestClipSec(lengths);
  // Filler at either edge ("Yeah. Okay so." before the story, "All right. Yeah." after it) is dropped before the pauses.
  return ordered.map((pick, index) => {
    const neighbours = { notBefore: ordered[index - 1]?.endSec, notAfter: ordered[index + 1]?.startSec };
    const story = storySec && pick.contentType !== 'GAMEPLAY'
      ? completeStory(pick, manifest.cues, stories, { maxSec: storySec, ...neighbours }) : pick;
    const grown = story.endSec - story.startSec > lengths.padMaxSec;
    // Up to the chosen range (AUTO: 59 s, or the whole story); longer presets may reach their setup and payoff too.
    const context = extendForContext(story, manifest.cues, manifest.durationSec, { maxSec: (grown ? longest : lengths.padMaxSec) - 1, ...neighbours });
    const trimmed = trimFillerEdges(context, pick.contentType === 'GAMEPLAY' ? lengths.actionMinSec : lengths.minSec);
    return withFlow(padToPauses(trimmed, manifest.cues, manifest.durationSec, manifest.pauses, grown ? longest : lengths.padMaxSec), manifest.cues);
  });
}

export async function readTranscript(storage: S3StorageConfig, key: string) {
  const response = await fetch(createPresignedS3Url({ config: storage, method: 'GET', objectKey: key }), {
    redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 404) return null;
  if (!response.ok || !response.body) throw new Error('Source transcript unavailable');
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > 16 * 1024 * 1024) throw new Error('Source transcript exceeds 16 MiB');
    chunks.push(chunk);
  }
  return parseTranscript(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}

/** Analyzes one recording: reads platform captions or audio, and writes transcript.json. */
export type RecordingAnalyzer = (request: AnalysisRequest, storage: S3StorageConfig, prefix: string) => Promise<AnalysisOutcome>;

/** Stable clip id from the source and the selected range, so a restart cannot create a second clip or charge. */
export function stableClipId(sourceId: string, startSec: number, endSec: number) {
  const digest = createHash('sha256').update(JSON.stringify([sourceId, startSec, endSec])).digest();
  digest[6] = (digest[6]! & 15) | 0x80;
  digest[8] = (digest[8]! & 63) | 0x80;
  const hex = digest.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-');
}

export { clipTitle } from './clip-titles.js';

/** A user-facing reason for a failed analysis, from the underlying tool's error. */
export function describeAnalysisError(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  // A configuration problem will not fix itself on retry. The detail (model, language) is in the
  // "Source automation deferred" log line; the user only needs to know captions can't be made yet.
  if (text.includes('English-only whisper model')) return 'We can\'t make captions in this language yet. Contact support.';
  if (/Sign in to confirm|not a bot/i.test(text)) {
    return 'YouTube asked us for a sign-in check, so the video could not be downloaded. We\'ll try again automatically.';
  }
  if (/Private video|members-only|This video is private|Video unavailable|has been removed/i.test(text)) {
    return 'This video is private, members-only or removed, so it cannot be clipped.';
  }
  if (/HTTP Error 429|Too Many Requests/i.test(text)) return 'The platform is limiting downloads right now. We\'ll try again automatically.';
  if (/timed out|ETIMEDOUT|ECONNRESET|ENOTFOUND/i.test(text)) return 'The download timed out. We\'ll try again automatically.';
  return 'We could not finish checking this recording. We\'ll try again automatically.';
}

/** The plan's analysis hours ran out between the check and the charge (rolls the charge transaction back). */
class AnalysisHoursExhausted extends Error {}

/**
 * Lease for a running analysis. A heartbeat extends it every ANALYSIS_HEARTBEAT_MS, so a crashed or stopped
 * worker's job is retried, and its workspace job slot freed, within this time.
 */
const ANALYSIS_LEASE_MS = 3 * 60_000;

/**
 * Creator platform of a workspace's own uploads: one "Uploads" creator per workspace holds every uploaded file. It has no
 * channel to watch (watchNewRecordings stays false) and does not count toward the plan's creator limit.
 */
export const UPLOAD_PLATFORM = 'UPLOAD';

/**
 * Free makes this many clips of a recording on its own, best first, so one long video does not use most of the
 * month's clips. The other moments wait under MORE_MOMENTS_HOLD until the person asks for them (POST
 * /api/v1/replays/:id/more), which sets MORE_REQUESTED_HOLD and runs the recording again without the cap.
 */
export const FREE_CLIPS_PER_RECORDING = 3;
export const MORE_MOMENTS_HOLD = 'MORE_MOMENTS';
export const MORE_REQUESTED_HOLD = 'MORE_REQUESTED';

/** How many clips this run may make: null for no cap (paid plans, or more asked for). */
export function clipsAllowedThisRun(planTier: string | null | undefined, planHold: string | null, clipsAlreadyMade: number) {
  if (planHold === MORE_REQUESTED_HOLD || (planTier ?? 'FREE') !== 'FREE') return null;
  return Math.max(0, FREE_CLIPS_PER_RECORDING - clipsAlreadyMade);
}
const ANALYSIS_HEARTBEAT_MS = 30_000;

/**
 * Analyses running in this process, each with how to hand it back. A worker that is stopped (a deploy) while an
 * analysis is still running exits without reaching the analysis's own ending, so the claim's +1 on
 * automationFailures would stay and enough deploys would stop a healthy recording as "stopped responding".
 */
const runningAnalyses = new Map<string, () => Promise<unknown>>();

/**
 * Hands every analysis still running here back to the queue: the failure counter as it was before the claim and
 * due again now, so the next worker resumes it at once. For a worker about to exit; a run that ends after this
 * no longer matches its claim, so its own writes change nothing.
 */
export async function releaseRunningAnalyses() {
  const releases = [...runningAnalyses.values()];
  runningAnalyses.clear();
  const results = await Promise.allSettled(releases.map((release) => release()));
  return results.filter((result) => result.status === 'fulfilled').length;
}

/**
 * The attempt time of a recording someone asked for by hand ("Find moments"): long past, so it is due at once,
 * and earlier than any retry, so it goes ahead of the recordings found automatically.
 */
export const REQUESTED_ATTEMPT_AT = new Date(0);

/**
 * Recordings the worker may analyse: those of creators whose automatic clipping is on, and any a person asked for
 * (requestedAt). Switching automatic clipping off stops only the automatic part. Use it inside AND: it is an OR.
 */
export const MAY_ANALYZE = {
  OR: [{ creator: { autoMonitorEnabled: true } }, { requestedAt: { not: null } }],
} satisfies Prisma.ChannelVideoWhereInput;

/**
 * Workspaces the worker serves: all but those being deleted. One whose subscription ended is back on Free and is served
 * like any other Free workspace (effectivePlanFor holds it to Free limits).
 */
export const RUNNABLE_WORKSPACE = { deletionScheduledAt: null } satisfies Prisma.WorkspaceWhereInput;

/** Recordings a person pasted, uploaded or asked to search, not ones found by watching a channel. */
export const ASKED_FOR = { requestedAt: { not: null } } satisfies Prisma.ChannelVideoWhereInput;

/** Found, but nothing will happen until a person asks: automatic clipping is off and nobody asked for this one. */
export function waitsForRequest(video: {
  detectionStatus: string; clipJobId: string | null; planHold: string | null; requestedAt: Date | null;
  analysisStartedAt: Date | null; nextAutomationAttemptAt: Date | null; creator: { autoMonitorEnabled: boolean };
}, now = new Date()) {
  const running = Boolean(video.analysisStartedAt && video.nextAutomationAttemptAt && video.nextAutomationAttemptAt > now);
  return video.detectionStatus === 'DETECTED' && !video.clipJobId && !video.planHold && !video.requestedAt && !video.creator.autoMonitorEnabled && !running;
}

/**
 * Recordings waiting for analysis in one workspace: the ones asked for by hand first, then oldest first. With
 * `askedOnly`, none of those found by watching a channel.
 */
/** Said on a recording that automatic clipping found and the plan does not clip by itself. */
export const NOT_AUTOMATIC_MESSAGE = 'New videos start by themselves on Starter. Use "Find moments" to clip this one now.';

/**
 * On a plan that does not watch channels, recordings found that way do not start by themselves: the ones still
 * waiting are set aside for "Find moments", so they never spend hours the person wanted for a video of their choice.
 * One already paid for, or with clips made by its first pass, is finished as if it had been asked for.
 */
export async function setAsideUnasked(prisma: PrismaClient, workspaceId: string, now = new Date()) {
  const unasked = { workspaceId, clipJobId: null, detectionStatus: 'DETECTED', requestedAt: null } satisfies Prisma.ChannelVideoWhereInput;
  await prisma.channelVideo.updateMany({
    where: { ...unasked, planHold: null, creator: { autoMonitorEnabled: true }, OR: [{ analysisCostJson: { not: '{}' } }, { clips: { some: {} } }] },
    data: { requestedAt: now },
  });
  const { count } = await prisma.channelVideo.updateMany({
    where: {
      ...unasked, analysisCostJson: '{}', clips: { none: {} },
      // Not one being analysed right now: its claim lies in the future (analyzeSource).
      OR: [{ analysisStartedAt: null }, { nextAutomationAttemptAt: null }, { nextAutomationAttemptAt: { lte: now } }],
    },
    data: { detectionStatus: 'SKIPPED', planHold: null, nextAutomationAttemptAt: null, automationError: NOT_AUTOMATIC_MESSAGE },
  });
  return count;
}

export async function readySources(prisma: PrismaClient, workspaceId: string, take = 8, askedOnly = false) {
  const now = new Date();
  const base = { workspaceId, clipJobId: null, detectionStatus: 'DETECTED', AND: [askedOnly ? ASKED_FOR : MAY_ANALYZE] } satisfies Prisma.ChannelVideoWhereInput;
  const requested = await prisma.channelVideo.findMany({
    where: { ...base, nextAutomationAttemptAt: { lte: REQUESTED_ATTEMPT_AT } },
    orderBy: { detectedAt: 'asc' }, take, select: { id: true },
  });
  if (requested.length >= take) return requested;
  const rest = await prisma.channelVideo.findMany({
    where: {
      ...base, id: { notIn: requested.map((row) => row.id) },
      OR: [{ nextAutomationAttemptAt: null }, { nextAutomationAttemptAt: { lte: now } }],
    },
    orderBy: [{ nextAutomationAttemptAt: { sort: 'asc', nulls: 'first' } }, { detectedAt: 'asc' }],
    take: take - requested.length,
    select: { id: true },
  });
  return [...requested, ...rest];
}

/**
 * Claim and analyze one recording, then create its clip jobs. Returns false when another worker holds it.
 * Analysis is bounded by the workspace plan: longest recording and recorded hours per billing period.
 */
/** Seconds of recording analysed per second of wall time, one decimal (null when nothing was timed). */
export function realtimeFactor(recordingSec: number, wallMs: number) {
  if (!(recordingSec > 0) || !(wallMs > 0)) return null;
  return Math.round((recordingSec / (wallMs / 1000)) * 10) / 10;
}

export async function analyzeSource(prisma: PrismaClient, sourceId: string, storage: S3StorageConfig, analyzer?: RecordingAnalyzer) {
  const source = await prisma.channelVideo.findUnique({
    where: { id: sourceId },
    include: { creator: { include: { routes: { where: { enabled: true }, include: { socialAccount: true } } } } },
  });
  if (!source || source.clipJobId || source.detectionStatus !== 'DETECTED' || !(source.creator.autoMonitorEnabled || source.requestedAt)) return false;
  const workspaceId = source.workspaceId;
  // Asked for by hand: the rest of a first pass keeps its place at the front of the queue.
  const requeueAt = source.nextAutomationAttemptAt && source.nextAutomationAttemptAt <= REQUESTED_ATTEMPT_AT ? REQUESTED_ATTEMPT_AT : null;
  const claimedAt = new Date();
  const where = { id: source.id, clipJobId: null, detectionStatus: 'DETECTED', nextAutomationAttemptAt: source.nextAutomationAttemptAt };
  const claimed = await prisma.channelVideo.updateMany({
    where: { ...where, OR: [{ nextAutomationAttemptAt: null }, { nextAutomationAttemptAt: { lte: claimedAt } }] },
    // The attempt counts when it is claimed, not when it fails: a recording that kills the worker (out of memory,
    // SIGKILL) never reaches the catch below, so counting there alone would retry it forever. Every normal ending
    // writes the counter back (release restores it, failures and successes set their own value).
    data: {
      nextAutomationAttemptAt: new Date(claimedAt.getTime() + ANALYSIS_LEASE_MS), analysisStartedAt: claimedAt, analysisProgress: 0,
      automationFailures: { increment: 1 },
    },
  });
  if (!claimed.count) return false;
  const current = { id: source.id, clipJobId: null, detectionStatus: 'DETECTED', analysisStartedAt: claimedAt };
  const priorFailures = source.automationFailures ?? 0;
  if (priorFailures >= analysisMaxFailures() && source.analysisStartedAt) {
    // Every normal ending clears analysisStartedAt, so one still set here means the last attempt never finished: it
    // crashed or was killed. Stop instead of taking the worker down again. The counter alone does not say that: a
    // recording the platform did not return counts there too, and gets UNREACHABLE_MAX_TRIES tries and its own reason.
    await prisma.channelVideo.updateMany({ where: current, data: {
      analysisStartedAt: null, detectionStatus: 'SKIPPED', nextAutomationAttemptAt: null, automationFailures: priorFailures,
      automationError: `Analysis stopped responding. Stopped after ${priorFailures} tries. Use "Find moments" to try again.`,
    } });
    console.error('Source automation abandoned after repeated unfinished attempts', source.id);
    return true;
  }
  const heartbeat = setInterval(() => {
    void prisma.channelVideo.updateMany({ where: current, data: { nextAutomationAttemptAt: new Date(Date.now() + ANALYSIS_LEASE_MS) } })
      .catch(() => undefined);
  }, ANALYSIS_HEARTBEAT_MS);
  const release = (data: Record<string, unknown>) => prisma.channelVideo.updateMany({
    where: current, data: { analysisStartedAt: null, automationFailures: priorFailures, ...data },
  });
  const prefix = buildSourceBundlePrefix(workspaceId, source.creatorId, source.id);
  runningAnalyses.set(source.id, () => release({ nextAutomationAttemptAt: requeueAt ?? new Date(), analysisProgress: 0 }));

  try {
    // The language picked for this run, when one was, stands in for the creator's everywhere below.
    const creator = { ...source.creator, spokenLanguage: recordingLanguage(source.spokenLanguage, source.creator.spokenLanguage) };
    const { requiredTopics, bannedKeywords, evaluate } = creatorCompliance(creator);
    const score = (text: string) => {
      const compliance = evaluate(text);
      return compliance.passed ? compliance.score + 5 * compliance.matchedTopics.length : 0;
    };

    // An uploaded file (Recordings > Upload) is analysed from storage like a platform recording is from its link.
    const uploaded = creator.platform === UPLOAD_PLATFORM;
    const transcriptKey = `${prefix}/transcript.json`;
    let manifest = await readTranscript(storage, transcriptKey);
    let manifestKey = transcriptKey;
    let shared = false;
    /** A transcript of its own covers the recording whole: nothing is left to check part by part. */
    const ownTranscript = manifest !== null;
    const choice = await loadChoiceProfile(prisma, workspaceId, creator.id);
    // Clips a first pass already made of this recording (first-pass.ts); none means this run may be a first pass.
    // A clip that was stopped is a moment again (cancelClip), so its part of the video is free.
    const earlierClips = await prisma.clipJob.findMany({ where: { sourceVideoId: source.id, NOT: { executionStatus: 'CANCELLED', archivedAt: { not: null } } }, orderBy: { createdAt: 'asc' },
      select: { id: true, startSec: true, endSec: true } });
    // A long recording is checked part by part (run-parts.ts). One whose hours were already charged as a whole, or that was
    // clipped while live, is finished the way it was started.
    let parts = parseRunParts(source.partsJson);
    const chargedWhole = !source.partsJson && (source.analysisCostJson !== '{}' || source.liveChargedSec > 0);
    let plannedParts: Span[] = [];
    let runPart: Span | null = null;
    /** Ends this run: the next part goes back in the queue, or the recording is finished with `data`. */
    const finish = (data: Prisma.ChannelVideoUpdateManyMutationInput & { clipJobId?: string | null }) => {
      // Without a part ("ask for more" reads what was checked), one that was started and held back still has to be finished.
      const after = runPart ? { ...parts, done: [...parts.done, runPart] } : ownTranscript ? { ...parts, done: parts.paid } : parts;
      if (!runPart && !source.partsJson) return data;
      const partsJson = JSON.stringify(after);
      return nextPart(plannedParts, after)
        ? { ...data, partsJson, clipJobId: null, detectionStatus: 'DETECTED', nextAutomationAttemptAt: requeueAt, analysisStartedAt: null,
          analysisProgress: null, planHold: null, automationError: null, automationFailures: 0 }
        : { ...data, partsJson };
    };
    // "More clips" and "ask for more" pick from what was already checked, in every part of it.
    if (!manifest && source.planHold === MORE_REQUESTED_HOLD && parts.done.length) {
      const row = await prisma.transcript.findUnique({ where: { channelVideoId: source.id }, select: { objectKey: true } });
      manifest = row ? await readTranscript(storage, row.objectKey) : null;
      if (manifest) { manifestKey = row!.objectKey; shared = true; }
    }
    /** How a recording ends when this part added nothing: with what its other parts gave, or null when they gave nothing. */
    const settled = async () => {
      const clean = { nextAutomationAttemptAt: null, planHold: null, automationError: null, automationFailures: 0 };
      if (await prisma.highlight.count({ where: { channelVideoId: source.id, clipId: null } })) return { ...clean, detectionStatus: 'MOMENTS_READY' };
      if (earlierClips.length) return { ...clean, detectionStatus: 'PROCESSING', clipJobId: earlierClips[0]!.id };
      return { ...clean, detectionStatus: 'SKIPPED', automationError: 'No moment strong enough to clip was found in this video.' };
    };
    let partial = false;
    /** A quick first pass on a captioned recording: only its refined moments, no rule picks to fill up (first-pass.ts). */
    let refinedOnly = false;
    if (!manifest && analyzer && (uploaded || isCreatorPlatformUrl(creator.platform, source.videoUrl))) {
      const workspace = await ensureCurrentBillingPeriod(prisma, workspaceId);
      const plan = planFor(workspace);
      const remainingSec = plan.monthlyAnalysisHours * 3600 - (workspace?.analysisSecondsUsed ?? 0);
      // Held recordings resume by themselves once an upgrade or the monthly reset makes room (pipeline.ts). Moments-first
      // analysis makes no clips, so it still finds moments; only clipping one needs a clip left.
      if (workspace && workspace.clipMode === 'AUTOPILOT' && workspace.clipsUsedThisPeriod >= workspace.monthlyClipLimit) {
        await release({ detectionStatus: 'SKIPPED', planHold: 'CLIP_QUOTA',
          automationError: `This month's ${workspace.monthlyClipLimit} clips are used up. Upgrade the plan to clip it now; it continues automatically.` });
        return true;
      }
      // Chat bursts captured live for this broadcast, if a chat connector was running (chat-activity.ts). Only Twitch
      // and Kick: their recording's publish time is the broadcast start, which lines the counts up with the recording
      // (a YouTube replay is published when the stream ends, and no YouTube connector exists).
      const chatPeaks = creator.platform === 'TWITCH' || creator.platform === 'KICK'
        ? await chatPeaksForRecording(prisma, {
          platform: creator.platform, channel: creator.handle, startedAt: source.publishedAt, durationSec: source.durationSec,
        }).catch(() => [] as number[])
        : [];
      // Moments viewers clipped in a Twitch replay (TWITCH_VIEWER_CLIPS=on): people's own picks, read once per analysis.
      const viewerClipPeaks = creator.platform === 'TWITCH' && source.externalVideoId
        ? await twitchViewerClipPeaks(source.externalVideoId, source.durationSec ?? Number.POSITIVE_INFINITY).catch(() => [] as number[])
        : [];
      const chosen = sourceSegment(source);
      const longestRunSec = Math.min(plan.maxRecordingHours, plan.maxRunHours ?? Infinity) * 3600;
      const range = chosen ?? { startSec: 0, endSec: source.durationSec };
      // Once it was started in parts it stays so: read as a whole now, its paid part would be charged again and never end.
      const inParts = !chargedWhole && (source.partsJson !== null || !await wholeAnalysisReady(prisma, creator, source, chosen, longestRunSec));
      // Plans that check one stretch per run (Free) take it whole; the others go on by themselves, part after part.
      const byItself = plan.maxRunHours === null;
      const oneGoSec = byItself ? LONGEST_PART_SEC : longestRunSec;
      if (inParts) {
        plannedParts = !chosen && range.endSec > longestRunSec ? [] : byItself ? partsOf(range) : [range];
        // Asked for again after every part was checked and nothing was found (the creator's rules changed, say): the parts
        // already paid for are picked from again.
        if (plannedParts.length && parts.done.length && !nextPart(plannedParts, parts) && !earlierClips.length
          && !await prisma.highlight.count({ where: { channelVideoId: source.id } })) parts = { ...parts, done: [] };
        runPart = nextPart(plannedParts, parts, [...chatPeaks, ...viewerClipPeaks]);
        if (!runPart && parts.done.length) {
          // Nothing left that this plan checks by itself (a paid plan ended between two parts).
          await release(await settled());
          return true;
        }
      }
      const inOneGo = !runPart || coveredSec(range, [runPart]) >= 0.9 * (range.endSec - range.startSec);
      // A recording checked in one go keeps its own key in the shared cache, so workspaces keep sharing it.
      const part = inOneGo ? chosen : runPart;
      const partSec = part ? part.endSec - part.startSec : source.durationSec;
      // The second pass of a part was charged by its first pass, and a broadcast clipped live paid for its live windows:
      // neither needs hours left.
      const paidBefore = chargedWhole || (runPart !== null && isIn(runPart, parts.paid));
      const leftToCheck = () => {
        const rest = plannedParts.filter((p) => !isIn(p, parts.done)).reduce((sum, p) => sum + p.endSec - p.startSec, 0);
        return `This month's ${plan.monthlyAnalysisHours} hours of video are used up. ${Math.round(rest / 360) / 10} hours of this recording are left to check. Upgrade to continue.`;
      };
      if (!paidBefore && !inOneGo && partSec > remainingSec) {
        await release({ detectionStatus: 'SKIPPED', planHold: 'ANALYSIS_HOURS', automationError: leftToCheck() });
        return true;
      }
      if (remainingSec <= 0 && !paidBefore) {
        await release({ detectionStatus: 'SKIPPED', planHold: 'ANALYSIS_HOURS',
          automationError: `This plan's ${plan.monthlyAnalysisHours} hours of recording analysis are used up for this month. Upgrade to continue.` });
        return true;
      }
      // One whose length is not known, or was guessed, is refused past one part's length: that measures it, and it comes back in parts.
      const maxRecordingSec = Math.min(plan.maxRecordingHours * 3600, paidBefore ? Infinity : remainingSec);
      const measuring = inParts && !part && maxRecordingSec > oneGoSec;
      // Progress for the people watching (dashboard and Livestreams), written at most every 5 seconds.
      let progressWrittenAt = 0;
      let progressWritten = 0;
      const onProgress = (fraction: number) => {
        // A step that ends soon after the last write still lands when it moves the bar a lot (diarize 25 % then
        // rank 30 % a second later: the 30 % was dropped, and the bar sat at 25 % through the whole refine).
        if (Date.now() - progressWrittenAt < 5_000 && fraction < 1 && fraction - progressWritten < 0.05) return;
        progressWrittenAt = Date.now();
        progressWritten = fraction;
        void prisma.channelVideo.updateMany({ where: current, data: { analysisProgress: Math.max(0, Math.min(1, fraction)) } })
          .catch(() => undefined);
      };
      const share = inOneGo || !part ? 1 : partSec / (range.endSec - range.startSec);
      const fast = await bookFastFirstVideo(prisma, {
        workspaceId, sourceId: source.id, planTier: workspace?.planTier ?? 'FREE', asked: source.requestedAt !== null,
        lengthSec: part ? part.endSec - part.startSec : source.durationSec || maxRecordingSec,
      }).catch((error: unknown) => { console.warn('Fast first video could not be booked', logSafeError(error)); return null; });
      const outcome = await sharedAnalysis(prisma, storage, analyzer, {
        ...(fast ? { fastTranscription: true, hostedBudgetSec: fast.budgetSec, onHostedAudio: fast.add } : {}),
        platform: creator.platform, externalVideoId: source.externalVideoId, spokenLanguage: creator.spokenLanguage, firstPass: !earlierClips.length && !paidBefore,
        videoUrl: source.videoUrl, title: source.title,
        maxRecordingSec: measuring ? oneGoSec : maxRecordingSec, ...(share < 1 ? { maxRefines: Math.max(3, Math.ceil(MAX_LOCAL_REFINES * share)) } : {}), onProgress, planTier: workspace?.planTier ?? 'FREE', chatPeaks, viewerClipPeaks, segment: part,
        ...(source.publishedAt ? { publishedAtMs: source.publishedAt.getTime() } : {}),
        ...(uploaded ? { mediaUrl: createPresignedS3Url({ config: storage, method: 'GET', objectKey: `${prefix}/source.mp4`, expiresSec: 3600 }) } : {}),
        // The first moments, from captions, shown on the recording page while the full analysis runs.
        onDraftMoments: (moments) => {
          void prisma.channelVideo.updateMany({ where: current, data: { draftMomentsJson: JSON.stringify(moments.slice(0, 12)) } })
            .catch(() => undefined);
        },
      }).finally(() => fast?.settle());
      if (outcome.status === 'BUSY') {
        await release({ nextAutomationAttemptAt: new Date(Date.now() + 2 * 60_000), automationError: 'Analysis in progress. We\'ll check again shortly.' });
        return true;
      }
      if (outcome.status === 'NOT_READY') {
        if (outcome.permanent && parts.done.length) {
          // The recording is shorter than was reported: what was checked is all there is.
          plannedParts = [];
          await release(finish(await settled()));
          return true;
        }
        if (outcome.permanent) {
          await release({ detectionStatus: 'SKIPPED', nextAutomationAttemptAt: null, automationError: outcome.reason });
          return true;
        }
        if (outcome.blocked) {
          // YouTube refuses this server, not this recording: wait without counting it against the recording, so
          // nothing is given up while access is being fixed (a proxy or cookies), and check again in half an hour.
          await release({ nextAutomationAttemptAt: new Date(Date.now() + 30 * 60_000), automationError: outcome.reason });
          return true;
        }
        if (outcome.unreachable) {
          // The platform keeps returning no recording: stop after a few tries instead of checking forever. Each wait is
          // twice the last, about five hours in all, so an hour of trouble at the platform does not end the recording.
          const misses = priorFailures + 1;
          if (misses >= UNREACHABLE_MAX_TRIES) {
            await release({ detectionStatus: 'SKIPPED', nextAutomationAttemptAt: null, automationFailures: misses,
              automationError: 'The platform did not return this recording to our server (removed, private, or access refused). Use "Find moments" to try again.' });
            return true;
          }
          await release({ nextAutomationAttemptAt: new Date(Date.now() + analysisRetryDelayMs(misses)), automationFailures: misses, automationError: outcome.reason });
          return true;
        }
        await release({ nextAutomationAttemptAt: new Date(Date.now() + 10 * 60_000), automationError: outcome.reason });
        return true;
      }
      if (outcome.status === 'TOO_LONG') {
        const hours = (outcome.durationSec / 3600).toFixed(1);
        if (inParts && !part && byItself && outcome.durationSec > LONGEST_PART_SEC && outcome.durationSec <= longestRunSec) {
          // Longer than one part: now that its length is known it runs again at once, part by part.
          await release({ durationSec: outcome.durationSec, nextAutomationAttemptAt: requeueAt ?? new Date(), planHold: source.planHold, automationError: null });
          return true;
        }
        // A followed recording longer than the plan allows is not refused: its busiest stretch that fits is clipped
        // now (by chat bursts when they were captured, else from the start), and the rest waits for an upgrade.
        const window = !chosen && outcome.durationSec > longestRunSec
          ? clipWindow(outcome.durationSec, Math.min(longestRunSec, maxRecordingSec), [...chatPeaks, ...viewerClipPeaks]) : null;
        if (window) {
          await release({
            durationSec: outcome.durationSec, segmentStartSec: window.startSec, segmentEndSec: window.endSec,
            nextAutomationAttemptAt: new Date(), planHold: null,
            automationError: plan.maxRunHours !== null
              ? `This recording is ${hours} hours long. Your plan clips ${plan.maxRunHours === 1 ? 'an hour' : `${plan.maxRunHours} hours`} at a time, so its busiest part comes first.`
              : `This ${hours}-hour recording is longer than the plan allows (${plan.maxRecordingHours} hours), so its busiest ${((window.endSec - window.startSec) / 3600).toFixed(1)} hours are clipped. Upgrade to clip longer recordings.`,
          });
          return true;
        }
        await release({
          detectionStatus: 'SKIPPED', ...(part ? {} : { durationSec: outcome.durationSec }),
          planHold: outcome.durationSec > plan.maxRecordingHours * 3600 ? 'RECORDING_LENGTH' : 'ANALYSIS_HOURS',
          automationError: outcome.durationSec > plan.maxRecordingHours * 3600
            ? `This ${hours}-hour recording is longer than the plan allows (${plan.maxRecordingHours} hours). Upgrade to clip it.`
            : `This ${hours}-hour recording exceeds the analysis hours left this month. Upgrade to clip it.`,
        });
        return true;
      }
      // Every workspace is charged the recorded time it uses, even when the analysis was shared, but
      // only once per recording: a retry after a rule change reuses the analysis it already paid for.
      // (A broadcast clipped live paid for its live windows only: the rest is charged below.)
      const alreadyCharged = (!source.partsJson && source.analysisCostJson !== '{}') || (runPart !== null && isIn(runPart, parts.paid));
      // A pasted replay with a chosen part is charged that part's length, not the whole recording's.
      const fullChargeSec = part ? Math.min(outcome.manifest.durationSec, part.endSec - part.startSec) : outcome.manifest.durationSec;
      // Checked in one go: what was checked is what the platform sent, not the length that was reported.
      if (inParts && inOneGo) {
        runPart = part ?? { startSec: 0, endSec: outcome.manifest.durationSec };
        plannedParts = [runPart];
      }
      const paidParts = { ...parts, paid: paidBefore || !runPart ? parts.paid : [...parts.paid, runPart] };
      // A broadcast clipped live already paid for its live windows: the final pass charges only the rest (read again
      // inside the charge below, so a live window that finished meanwhile is not charged twice).
      let chargeSec = finalPassChargeSec(fullChargeSec, source.liveChargedSec);
      const limitSec = plan.monthlyAnalysisHours * 3600;
      // One transaction: the cost is recorded only while this worker still holds the analysis lease, and
      // the hours are charged only if they still fit (another recording may have used them meanwhile).
      const charge = await prisma.$transaction(async (tx) => {
        const held = await tx.channelVideo.updateMany({
          where: current, data: {
            analysisCostJson: JSON.stringify({ ...outcome.cost, cacheHit: outcome.cacheHit }),
            analysisFinishedAt: new Date(), ...(runPart ? { partsJson: JSON.stringify(paidParts) } : {}),
            analysisMs: typeof outcome.cost['wallSec'] === 'number' ? Math.round(outcome.cost['wallSec'] * 1000) : null,
            realtimeFactor: typeof outcome.cost['wallSec'] === 'number'
              ? realtimeFactor(outcome.manifest.durationSec, outcome.cost['wallSec'] * 1000) : null,
          },
        });
        if (!held.count) return 'LEASE_LOST' as const;
        const liveChargedSec = (await tx.channelVideo.findUnique({ where: { id: source.id }, select: { liveChargedSec: true } }))?.liveChargedSec ?? 0;
        chargeSec = finalPassChargeSec(fullChargeSec, liveChargedSec);
        if (alreadyCharged || chargeSec <= 0) return 'CHARGED' as const;
        const charged = await tx.workspace.updateMany({
          where: { id: workspaceId, analysisSecondsUsed: { lte: limitSec - chargeSec } },
          data: { analysisSecondsUsed: { increment: chargeSec } },
        });
        if (charged.count) return 'CHARGED' as const;
        // Live hours already paid: the final pass is never refused for the rest; it uses what is left of the month.
        if (liveChargedSec > 0) {
          await tx.workspace.updateMany({ where: { id: workspaceId, analysisSecondsUsed: { lt: limitSec } }, data: { analysisSecondsUsed: limitSec } });
          return 'CHARGED' as const;
        }
        throw new AnalysisHoursExhausted();
      }).catch((error: unknown) => {
        if (error instanceof AnalysisHoursExhausted) return 'NO_HOURS' as const;
        throw error;
      });
      // Another worker took the recording over (this lease expired); it owns every further write.
      if (charge === 'LEASE_LOST') return true;
      if (charge === 'NO_HOURS') {
        const hours = (chargeSec / 3600).toFixed(1);
        await release({ detectionStatus: 'SKIPPED', ...(part ? {} : { durationSec: chargeSec }), planHold: 'ANALYSIS_HOURS',
          automationError: !inOneGo ? leftToCheck() : `This ${hours}-hour recording exceeds the analysis hours left this month. Upgrade to clip it.` });
        return true;
      }
      parts = paidParts;
      manifest = share < 1 ? { ...outcome.manifest, slots: Math.max(1, Math.ceil(clipSlots(range.endSec - range.startSec) * share)) } : outcome.manifest;
      partial = outcome.partial === true;
      refinedOnly = partial && Number((outcome.cost as { firstPassRefined?: unknown }).firstPassRefined) > 0;
      // The part analysed has its own manifest (sharedAnalysisId): the whole recording's may be missing or older.
      manifestKey = `${sharedRecordingPrefix(creator.platform, sharedAnalysisId(source.externalVideoId, part), creator.spokenLanguage)}/transcript.json`;
      shared = true;
    }
    if (!manifest) {
      await release({ nextAutomationAttemptAt: new Date(Date.now() + 10 * 60_000),
        automationError: 'Waiting for the recording to become available. We\'ll check again automatically.' });
      return true;
    }
    // Uploaded or chunked media lives in storage; caption-first analysis renders straight from the platform.
    const sectionUrl = manifest.mediaUrl && isCreatorPlatformUrl(creator.platform, manifest.mediaUrl) ? manifest.mediaUrl : null;
    const sourceKey = manifest.chunkSeconds ? `${prefix}/chunks/0.mp4` : `${prefix}/source.mp4`;
    if (!sectionUrl) {
      const media = await fetch(createPresignedS3Url({ config: storage, method: 'HEAD', objectKey: sourceKey }), {
        method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(15_000),
      });
      if (media.status === 404) {
        throw manifest.chunkSeconds ? new Error('Recording upload is missing') : new UnreadableMediaError(null, ORIGINAL_REMOVED_MESSAGE);
      }
      if (!media.ok) throw new Error('Source video unavailable');
      const size = Number(media.headers.get('content-length'));
      // An upload may be large (each render then cuts only its part); recording chunks never are.
      if (size <= 0 || size > (uploaded ? MAX_UPLOAD_BYTES : MAX_SOURCE_BYTES)) throw new Error('Invalid source video size');
    }

    const candidate = manifest.highlight;
    const selected: SelectedHighlight[] = candidate ? [{
      ...candidate, rank: 0,
      contentType: classifySegment(manifest.cues, candidate.startSec, candidate.endSec, manifest.peaks),
      transcript: spokenText(manifest.cues.filter((cue) => cue.startSec >= candidate.startSec && cue.endSec <= candidate.endSec)),
      cues: manifest.cues.filter((cue) => cue.startSec >= candidate.startSec && cue.endSec <= candidate.endSec)
        .map((cue) => shiftCue(cue, -candidate.startSec)),
    }] : shared ? chooseForWorkspace(manifest, evaluate, choice, requiredTopics.length, refinedOnly)
      : pickForRecording(manifest, score, choice.lengths);
    // What the creator asked to make from this recording (Clip a video > What to make) re-ranks the pick; a quick
    // first pass keeps its refined moments, and the full pass after it applies the ask.
    const strategy = parseRunStyle(source.runStyleJson).strategy;
    if (!candidate && !refinedOnly && steersPicking(strategy)) {
      selected.splice(0, selected.length, ...pickForStrategy(manifest, selected, score, choice.lengths, strategy));
    }
    // After a first pass, only moments that do not overlap its clips (an identical range is the same clip, linked).
    // A moment whose transcript is a speech-to-text loop would show broken captions: it is never clipped.
    const highlights = withoutMadeOverlaps(selected, earlierClips)
      .filter(highlight => evaluate(highlight.transcript).passed && !transcriptLoops(highlight.transcript));
    // Moments first (the default): keep the moments and render none. A person picks which become clips
    // (clipMoment), and only those use the monthly clip quota. Autopilot renders every moment.
    // A replay pasted or a file uploaded by hand asked for clips of that one video: it is clipped whole, as before.
    const clipMode = (await ensureCurrentBillingPeriod(prisma, workspaceId))?.clipMode;
    const momentsFirst = clipMode !== 'AUTOPILOT' && !['UPLOAD', 'PASTED_REPLAY'].includes(source.detectionSource);
    if (!highlights.length && earlierClips.length && momentsFirst && !partial) {
      // Every moment left is one somebody already clipped: nothing new to pick.
      await release(finish({ detectionStatus: 'MOMENTS_READY', nextAutomationAttemptAt: null, durationSec: manifest.durationSec,
        planHold: null, automationError: null, automationFailures: 0 }));
      return true;
    }
    if (!highlights.length && earlierClips.length && !momentsFirst) {
      await release(finish({ detectionStatus: 'PROCESSING', clipJobId: earlierClips[0]!.id, durationSec: manifest.durationSec,
        planHold: null, automationError: null, automationFailures: 0 }));
      return true;
    }
    // A first pass found nothing usable in its stretches: straight back for the whole recording (it is charged now, so
    // the next run is never a first pass again).
    if (!highlights.length && partial) {
      await release({ nextAutomationAttemptAt: requeueAt, durationSec: manifest.durationSec });
      return true;
    }
    if (!highlights.length) {
      // Say why nothing reached the Approval Queue, so the user knows what to change.
      const reason = requiredTopics.length
        ? `No moment in this video mentions the creator's required topics (${requiredTopics.join(', ')}). Edit the creator's rules to clip videos like this.`
        : bannedKeywords.length
          ? 'Every strong moment used one of the creator’s banned words, so nothing was clipped.'
          : 'No moment strong enough to clip was found in this video.';
      const earlier = parts.done.length ? await settled() : null;
      await release(finish({ durationSec: manifest.durationSec, ...(earlier ?? { detectionStatus: 'SKIPPED', automationError: reason }) }));
      return true;
    }

    await ensureCurrentBillingPeriod(prisma, workspaceId);
    if (runPart && parts.done.some((span) => span.startSec !== runPart!.startSec)) {
      manifestKey = await storeMergedParts(prisma, storage, source.id, `${prefix}/parts.json`, manifest, runPart) ?? manifestKey;
    }
    // Which transcript the recording was analyzed with (the cues stay in object storage).
    await prisma.transcript.upsert({
      where: { channelVideoId: source.id },
      create: {
        workspaceId, channelVideoId: source.id, objectKey: manifestKey,
        source: manifest.source ?? 'UPLOAD',
        language: creator.spokenLanguage, cueCount: manifest.cues.length, durationSec: manifest.durationSec,
      },
      update: { objectKey: manifestKey, source: manifest.source ?? 'UPLOAD', language: creator.spokenLanguage, cueCount: manifest.cues.length, durationSec: manifest.durationSec },
    });
    const { ordered, stableIds, momentClips, decisionFor, highlightRow } = await prepareMoments(prisma, storage, {
      source, creator, manifest, highlights, evaluate, requiredTopics, choice, sectionUrl, prefix, sourceKey,
    });
    const tags = JSON.parse(creator.tagsJson) as string[];
    // This week's searches for the creator's name, for captions (cached per week; fetched now when missing).
    const trends = await creatorTrends(prisma, creator, { wait: true });
    const createdBase = Date.now();

    // Moments first: store the moments (see momentsFirst above); Autopilot renders every moment below.
    if (momentsFirst) {
      await prisma.$transaction(async (tx) => {
        const linked = await tx.channelVideo.updateMany({
          where: current,
          data: partial
            // A first pass: back in the queue for the rest of the recording; its moments can be clipped meanwhile.
            ? { analysisStartedAt: null, nextAutomationAttemptAt: requeueAt, durationSec: manifest.durationSec, automationError: null, automationFailures: 0 }
            : finish({ detectionStatus: 'MOMENTS_READY', analysisStartedAt: null, nextAutomationAttemptAt: null, durationSec: manifest.durationSec,
                automationError: null, automationFailures: 0, planHold: null }),
        });
        if (!linked.count) return;
        // A later (full) analysis replaces the moments nobody picked; moments already clipped stay.
        await tx.highlight.deleteMany({ where: { channelVideoId: source.id, clipId: null,
          ...(runPart ? { startSec: { gte: runPart.startSec, lt: runPart.endSec } } : {}) } });
        const kept = new Set((await tx.highlight.findMany({ where: { id: { in: stableIds } }, select: { id: true } })).map((row) => row.id));
        for (const [index, id] of stableIds.entries()) {
          if (kept.has(id)) continue;
          kept.add(id);
          await tx.highlight.create({ data: {
            id, ...highlightRow(index), clipId: null,
            clipDataJson: JSON.stringify({ clip: momentClips[index]!, decision: decisionFor(index), tags } satisfies StoredMoment),
          } });
        }
      });
      return true;
    }

    try {
      await prisma.$transaction(async (tx) => {
        const linked = await tx.channelVideo.updateMany({
          where: current, data: { detectionStatus: 'PROCESSING', durationSec: manifest.durationSec, automationError: null, analysisStartedAt: null },
        });
        if (!linked.count) return;
        // A lapsed paid plan is held to Free limits; look that up once for every clip this run reserves.
        const clipCeiling = await lapsedClipCeiling(tx, workspaceId);
        let firstClipId: string | null = null;
        // Campaigns that name target platforms keep the clips off the others.
        const campaignPlatforms = await allowedPlatforms(tx, workspaceId, creator.id);
        // Clip IDs are stable per moment. A moment listed twice, or a clip an earlier run of this recording
        // already made, is linked instead of created again: a duplicate insert would fail the whole
        // transaction (P2002) and retry the recording forever.
        // Best Total Value first (Thompson-sampled order): created, charged and rendered in that order.
        const existing = await tx.clipJob.findMany({ where: { id: { in: stableIds } }, select: { id: true, sourceVideoId: true } });
        const madeIds = new Set(existing.map((clip) => clip.id));
        for (const clip of existing) if (clip.sourceVideoId === source.id) firstClipId ??= clip.id;
        // How many moments were left without a clip when the monthly clip limit ran out (0: it did not run out).
        let heldMoments = 0;
        // Free's per-recording cap (clipsAllowedThisRun): the moments past it wait until more are asked for.
        const planTier = (await tx.workspace.findUnique({ where: { id: workspaceId }, select: { planTier: true } }))?.planTier;
        const runCap = clipsAllowedThisRun(planTier, source.planHold,
          runPart ? earlierClips.filter((clip) => clip.startSec < runPart!.endSec && clip.endSec > runPart!.startSec).length : earlierClips.length);
        let madeThisRun = 0;
        let moreMoments = 0;
        for (const [index, { highlight }] of ordered.entries()) {
          const clipId = stableIds[index]!;
          if (madeIds.has(clipId)) continue;
          madeIds.add(clipId);
          const clipData = momentClips[index]!;
          const posts = routePostsFor({
            workspaceId, clipId, title: clipData.title, transcript: highlight.transcript, durationSec: clipData.durationSec,
            tags, routes: creator.routes, evaluate, campaignPlatforms,
            trends: clipTrends(trends, { transcript: highlight.transcript, title: clipData.title, category: highlight.category }, creator),
            creatorName: creator.displayName, category: highlight.category,
          });

          if (runCap !== null && madeThisRun >= runCap) {
            moreMoments = 1 + stableIds.slice(index + 1).filter((id) => !madeIds.has(id)).length;
            break;
          }
          if (!await reserveClipQuota(tx, workspaceId, clipCeiling)) {
            heldMoments = 1 + stableIds.slice(index + 1).filter((id) => !madeIds.has(id)).length;
            break;
          }
          firstClipId ??= clipId;
          madeThisRun += 1;
          await tx.clipJob.create({
            data: {
              ...clipData, id: clipId, workspaceId, creatorId: creator.id, quotaChargedAt: new Date(),
              // The render queue takes the oldest first; a millisecond apart keeps the strongest at the front.
              createdAt: new Date(createdBase + index), sourceVideoId: source.id,
              executionStatus: 'QUEUED', compliancePassed: true,
              publishPosts: { create: posts },
            },
          });
          await tx.highlight.create({ data: { ...highlightRow(index), clipId } });
          // The probability this clip was among those the quota could fit, so later policies can be evaluated offline.
          await tx.rankDecision.create({
            data: { workspaceId, clipId, stage: 'CHOOSE', policyVersion: RANKING_POLICY_VERSION, ...decisionFor(index) },
          });
        }
        firstClipId ??= moreMoments ? earlierClips[0]?.id ?? null : null;
        await tx.channelVideo.update({
          where: { id: source.id },
          data: !heldMoments && moreMoments && firstClipId
            // Free's cap: the clips made render as usual; the other moments are kept for "Make more clips".
            ? { ...finish({}), clipJobId: firstClipId, detectionStatus: 'PROCESSING', planHold: MORE_MOMENTS_HOLD, automationFailures: 0, analysisStartedAt: null,
                automationError: `${moreMoments} more ${moreMoments === 1 ? 'moment' : 'moments'} found in this recording.` }
            : heldMoments
            // The limit ran out: any clips already made still render, and the rest of the moments wait on a hold
            // (never dropped). Resuming runs this recording again; stable clip IDs skip the clips already made.
            ? { clipJobId: null, detectionStatus: 'SKIPPED', planHold: 'CLIP_QUOTA', analysisStartedAt: null,
                automationError: `The monthly clip limit is used up. Upgrade to unlock ${heldMoments} more ${heldMoments === 1 ? 'clip' : 'clips'} from this recording; it continues automatically.` }
            : firstClipId
            ? partial
              // A first pass: back in the queue for the rest of the recording. The worker renders the new clips
              // before it starts another analysis, so they are ready first.
              ? { clipJobId: null, detectionStatus: 'DETECTED', analysisStartedAt: null, nextAutomationAttemptAt: requeueAt, planHold: null, automationFailures: 0 }
              : finish({ clipJobId: firstClipId, detectionStatus: 'PROCESSING', planHold: null, automationFailures: 0 })
            // The monthly clip limit ran out before any clip was made: hold it until the plan allows more.
            : { detectionStatus: 'SKIPPED', planHold: 'CLIP_QUOTA', analysisStartedAt: null,
                automationError: 'The monthly clip limit is used up. Upgrade the plan to clip it now; it continues automatically.' },
        });
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      // Another worker created the same clips at the same moment. Link this recording to them, or stop
      // retrying with a clear reason when there is nothing to link (a retry would collide again).
      const made = await prisma.clipJob.findFirst({ where: { sourceVideoId: source.id }, orderBy: { startSec: 'asc' }, select: { id: true } });
      await prisma.channelVideo.updateMany({
        where: { id: source.id, clipJobId: null },
        data: made
          ? { clipJobId: made.id, detectionStatus: 'PROCESSING', planHold: null, automationError: null, analysisStartedAt: null }
          : { detectionStatus: 'SKIPPED', analysisStartedAt: null,
              automationError: 'Clips for this recording could not be created because they already exist. Review its clips or contact support.' },
      });
      console.error('Clip creation collided with existing clips', source.id, made ? 'linked existing clips' : 'gave up');
    }
    // Sequential episodes (SERIES_AUTOPILOT=true, off by default): connected clips just made become a
    // numbered series before they render or post, so titles and captions carry "Part N" and parts post in
    // order. A failure here leaves them as single clips and never fails the analysis.
    if (seriesAutopilotEnabled()) {
      await planRecordingSeries(prisma, workspaceId, source.id)
        .catch((error: unknown) => console.error('Series planning skipped', source.id, logSafeError(error)));
    }
    return true;
  } catch (error) {
    // A damaged or non-video upload: stop now with its own message (a retry reads the same file).
    if (error instanceof UnreadableMediaError) {
      await release({ detectionStatus: 'SKIPPED', nextAutomationAttemptAt: null, automationError: error.message });
      return true;
    }
    const message = describeAnalysisError(error);
    // Retries wait longer each time (10, 20, 40, 80 minutes) and stop after ANALYSIS_MAX_FAILURES in a row, so a
    // recording that can never be analysed does not take a worker every 10 minutes forever.
    const failures = priorFailures + 1;
    if (failures >= analysisMaxFailures()) {
      await release({ detectionStatus: 'SKIPPED', automationFailures: failures, nextAutomationAttemptAt: null,
        automationError: `${message} Stopped after ${failures} tries. Use "Find moments" to try again.` });
    } else {
      await release({ automationFailures: failures, nextAutomationAttemptAt: new Date(Date.now() + analysisRetryDelayMs(failures)),
        automationError: message });
    }
    // Log the cause (tool output, never credentials) so operators can see why analysis failed.
    // logSafeError strips query strings (presigned S3 signatures) and tokens that tool output may echo.
    console.error('Source automation deferred', source.id, logSafeError(error));
    return true;
  } finally {
    clearInterval(heartbeat);
    runningAnalyses.delete(source.id);
  }
}

/** A source and its creator as analysis reads them (with the creator's enabled routes). */
type SourceWithCreator = Prisma.ChannelVideoGetPayload<{ include: { creator: { include: { routes: { include: { socialAccount: true } } } } } }>;

/**
 * Value, order and describe the moments a run picked: Total Value with Thompson sampling, then everything each
 * moment's clip is made from, its ranking decision and its Highlight row. Shared by the analysis of a whole recording
 * and by live windows (live-automation.ts).
 */
export async function prepareMoments(prisma: PrismaClient, storage: S3StorageConfig, input: {
  source: SourceWithCreator; creator: SourceWithCreator['creator']; manifest: SourceTranscript; highlights: SelectedHighlight[];
  evaluate: ReturnType<typeof creatorCompliance>['evaluate']; requiredTopics: readonly string[]; choice: ChoiceProfile;
  sectionUrl: string | null; prefix: string; sourceKey: string;
}) {
  const { source, creator, manifest, highlights, evaluate, requiredTopics, choice, sectionUrl, prefix, sourceKey } = input;
  const workspaceId = source.workspaceId;
  const rankedBy = manifest.cost?.rankedBy === 'LLM' || manifest.cost?.rankedBy === 'CASCADE' ? manifest.cost.rankedBy : 'RULES';
  // Total Value (docs/RANKING_FUNNEL_RESEARCH.md, Phase 3): every candidate is valued up front, then clips are
  // made best first, so when the monthly quota cannot fit them all it goes to the most valuable ones.
  const learned = await loadLearnedModel(prisma, workspaceId, creator.id).catch(() => null);
  const valuation = await valuationContext(prisma, workspaceId, creator.id);
  const runStyle = parseRunStyle(source.runStyleJson);
  const selectedStyle = await resolveStyle(prisma, workspaceId, runStyle.editingStyleId);
  const rankingStyle = selectedStyle ?? await resolveStyle(prisma, workspaceId, await storedStyleOnPlan(prisma, workspaceId, creator.editingStyleId));
  const rules = rankingStyle?.spec.templates?.sequence;
  const ruleHooks = ruleHookScores(highlights, manifest.peaks);
  // Loud moments a second over all that was analysed: a loud stream's clips are measured against that stream.
  const analysedSec = manifest.segment ? manifest.segment.endSec - manifest.segment.startSec : manifest.durationSec;
  const loudness = manifest.peaks?.length && analysedSec > 0 ? manifest.peaks.length / analysedSec : undefined;
  const valued = highlights.map((highlight, position) => {
    const compliance = evaluate(highlight.transcript);
    const hook = ruleHooks[position];
    // Rule picks carry a computed flow score too; only a model hook score means the model ranked it.
    const highlightRankedBy = highlight.scores?.hook !== undefined ? rankedBy : 'RULES';
    const captionStyle = (runStyle.captionStyle ?? creator.defaultCaptionStyle) as CaptionStyleId;
    const peaks = manifest.peaks?.filter((t) => t >= highlight.startSec && t <= highlight.endSec).map((t) => t - highlight.startSec);
    const measured = creativeSignalsFor({
      cues: highlight.cues, transcript: highlight.transcript, durationSec: highlight.endSec - highlight.startSec,
      category: highlightCategory(highlight), contentType: highlight.contentType, layout: runStyle.layout ?? creator.defaultLayout, captionStyle,
      matchedTopics: compliance.matchedTopics, modelRanked: highlightRankedBy === 'LLM', peaks,
    });
    // A rule pick has no model category, reason or reaction grade: they come from what was measured in it.
    const rulePick = hook !== undefined;
    const category = rulePick && measured.category === 'OTHER' ? ruleCategory(measured, highlight.transcript) : measured.category;
    const signals = { ...measured, category };
    const reason = highlight.reason ?? (rulePick ? ruleReason(measured, compliance.matchedTopics) : undefined);
    const reaction = rulePick && highlight.scores?.reaction === undefined ? ruleReactionScore(peaks ? measured.loudPeaks : undefined,
      loudness && (highlight.endSec - highlight.startSec) * loudness) : undefined;
    const scored = scoreHighlight(!rulePick ? highlight
      : { ...highlight, scores: { ...highlight.scores, hook, ...(reaction === undefined ? {} : { reaction }) } },
    compliance, requiredTopics.length, choice);
    const learnedPrediction = shadowPrediction(learned, scored.scores);
    // The learned model ranks only once it has beaten the rules on held-out outcomes (Phase 2 gate).
    const fit = rankingStyle?.spec.motion.sourceStory && (runStyle.layout ?? creator.defaultLayout) === 'CENTER_CROP_9_16'
      ? signalFit(highlight.cues,highlight.endSec-highlight.startSec)
      : rules && (runStyle.layout ?? creator.defaultLayout) === 'CENTER_CROP_9_16'
      ? sequenceFit(planSequence(rules, highlight.cues, highlight.endSec-highlight.startSec), highlight.transcript) : 0;
    const engagement = learned?.eligible && learnedPrediction ? engagementFromLearned(learnedPrediction.value) : scored.total / 100 + fit;
    const value = totalValue({
      engagement, durationFit: scored.scores.duration, campaign: scored.scores.campaign, complianceScore: compliance.score,
      fatigue: fatigueOf({ category, topics: signals.topics }, valuation.recent, valuation.now),
    });
    return { highlight, compliance, scored, highlightRankedBy, category, signals, reason, learnedPrediction, value, ruleEngagement: !(learned?.eligible && learnedPrediction) };
  });
  const sampled = thompsonOrder(valued.map((v) => v.value.value), valuation.slots, EXPLORATION_SD[valuation.level]);
  const ordered = sampled.order.map((i) => ({ ...valued[i]!, propensity: sampled.propensities[i]!, explored: sampled.explored[i]! }));
  // Refined moments carry the words whisper already timed precisely. Storing them where the render looks for the
  // clip's captions saves transcribing each clip again (14-27 s a clip), when the render would use the same model.
  const captionModel = finalCaptionModel();
  if (sectionUrl && captionModel) {
    await Promise.all(highlights.map((highlight) => {
      if (!highlight.speech?.length || highlight.speechModel !== basename(captionModel)) return null;
      const cues = clipSpeechCues(highlight.speech, highlight.startSec, highlight.endSec);
      return cues.length
        ? seedClipCaptions(storage, clipCaptionCacheKey(sectionUrl, highlight.startSec, highlight.endSec, captionModel,
          clipLanguage(creator.spokenLanguage, manifest.cost)), cues)
        : null;
    }));
  }
  // The style picked for this run on the home page wins over the creator's defaults.
  const enableSfx = runStyle.enableSfx ?? creator.enableSfx;
  const usedTitles = new Map<string, number>();
  const tags = JSON.parse(creator.tagsJson) as string[];
  const stableIds = ordered.map(({ highlight }) => stableClipId(source.id, highlight.startSec, highlight.endSec));
  // Everything each moment's clip is made from, in Total Value order (titles numbered in that order).
  const momentClips: MomentClip[] = ordered.map((candidate) => {
    const { highlight, compliance } = candidate;
    const chunk = manifest.chunkSeconds ? Math.floor(highlight.startSec / manifest.chunkSeconds) : 0;
    // A moment that crosses a chunk boundary renders from the adjacent chunks joined together.
    const lastChunk = manifest.chunkSeconds ? Math.floor((highlight.endSec - 0.001) / manifest.chunkSeconds) : 0;
    // Section downloads start a second early so the first frame is never cut short.
    const offset = sectionUrl ? Math.max(0, Math.floor(highlight.startSec) - 1) : chunk * (manifest.chunkSeconds ?? 0);
    const captionStyle = (runStyle.captionStyle ?? creator.defaultCaptionStyle) as CaptionStyleId;
    const beat = pickSfxBeat(manifest, highlight);
    const sfxCues = enableSfx && beat !== undefined
      ? [{ preset: 'POP', atSec: beat - highlight.startSec, gainDb: -22 }] : [];
    // Each clip is titled from what is said in it; two clips with the same line get a part number.
    // The model's short title when it wrote a usable one, else the best sentence said in the clip, else
    // (no usable speech, e.g. gameplay) the recording's title and the moment's position. The render
    // replaces that stand-in once it has transcribed the clip (retitleFromSpeech).
    const baseTitle = usableModelTitle(highlight.title) ?? speechTitle(highlight.transcript)
      ?? momentTitle(source.title, highlight.startSec);
    const seen = (usedTitles.get(baseTitle) ?? 0) + 1;
    usedTitles.set(baseTitle, seen);
    return {
      title: seen > 1 ? `${baseTitle} (part ${seen})` : baseTitle,
      sourceUrl: source.videoUrl, startSec: highlight.startSec, endSec: highlight.endSec,
      durationSec: highlight.endSec - highlight.startSec, transcript: highlight.transcript,
      // "Match each clip" is resolved per clip at render (styleForClip), from the category saved with its moment.
      ...(selectedStyle ? { editingStyleId: selectedStyle.id, ...(selectedStyle.id === MATCH_STYLE_ID ? {} : { styleJson: JSON.stringify(selectedStyle.spec) }) } : {}),
      layout: runStyle.layout ?? creator.defaultLayout, captionStyle, enableSfx, sfxCuesJson: JSON.stringify(sfxCues),
      assScript: buildWordSyncedAss(highlight.cues, captionStyle), sourceOffsetSec: offset,
      sourceChunkCount: sectionUrl ? 1 : lastChunk - chunk + 1, contentType: highlight.contentType,
      speakerTurnsJson: JSON.stringify(speakerTurns(highlight.cues)),
      // Marks an automatic clip; for section renders the media comes from sourceSectionUrl instead.
      automationSourceKey: sectionUrl ? `${prefix}/section` : manifest.chunkSeconds ? `${prefix}/chunks/${chunk}.mp4` : sourceKey,
      sourceSectionUrl: sectionUrl,
      complianceScore: compliance.score, complianceReportJson: JSON.stringify(compliance),
      // Renders and posts of this workspace go highest Total Value first (readyClips, readyPosts), plus
      // the plan's queue boost (PLAN_PRIORITY_BOOST). The logged decision keeps the plain value.
      priority: candidate.value.value + valuation.priorityBoost,
    };
  });
  const decisionFor = (index: number): MomentDecision => {
    const candidate = ordered[index]!;
    return {
      predictedValue: candidate.value.value, propensity: candidate.propensity, explored: candidate.explored,
      featuresJson: JSON.stringify({
        scores: candidate.scored.scores, ruleTotal: candidate.scored.total, rank: candidate.highlight.rank, rankedBy: candidate.highlightRankedBy,
        position: index, candidates: ordered.length, slots: valuation.slots, exploration: valuation.level,
        totalValue: candidate.value, engagementFrom: candidate.ruleEngagement ? 'RULES' : 'LEARNED', learned: candidate.learnedPrediction,
      }),
    };
  };
  const highlightRow = (index: number) => {
    const { highlight, scored, highlightRankedBy, category, signals, reason } = ordered[index]!;
    return {
      workspaceId, channelVideoId: source.id, startSec: highlight.startSec, endSec: highlight.endSec,
      category, scoresJson: JSON.stringify(scored.scores), totalScore: scored.total,
      rankedBy: highlightRankedBy, reason: reason ?? null,
      reasonsJson: highlight.reasons ? JSON.stringify(highlight.reasons) : null,
      creativeSignalsJson: JSON.stringify(signals),
    };
  };
  return { ordered, stableIds, momentClips, decisionFor, highlightRow, tags };
}

/** Failed analyses in a row before a recording stops retrying by itself (ANALYSIS_MAX_FAILURES, default 5). */
export function analysisMaxFailures(env: NodeJS.ProcessEnv = process.env) {
  const value = Number(env['ANALYSIS_MAX_FAILURES']);
  return Number.isInteger(value) && value >= 1 && value <= 50 ? value : 5;
}

/** Wait before retry number `failures`: 10 minutes, doubling, at most 6 hours. */
export function analysisRetryDelayMs(failures: number) {
  return Math.min(6 * 3_600_000, 10 * 60_000 * 2 ** Math.max(0, failures - 1));
}

/** Brand rules of a creator, as analysis and clipping a moment both check them. */
export function creatorCompliance(creator: { requiredTopicsJson: string; bannedKeywordsJson: string; disallowLogos: boolean }) {
  const requiredTopics = JSON.parse(creator.requiredTopicsJson) as string[];
  const bannedKeywords = JSON.parse(creator.bannedKeywordsJson) as string[];
  const evaluate = (transcript: string, caption = '') => evaluateClipCompliance({
    transcript, caption, requiredTopics, bannedKeywords, disallowLogos: creator.disallowLogos, hasAddedLogos: false,
  });
  return { requiredTopics, bannedKeywords, evaluate };
}

/** Everything a moment's clip is made from: a ClipJob without its ID, owner, quota or posts. */
export type MomentClip = {
  editingStyleId?: string; styleJson?: string;
  title: string; sourceUrl: string; startSec: number; endSec: number; durationSec: number; transcript: string;
  layout: string; captionStyle: string; enableSfx: boolean; sfxCuesJson: string; assScript: string;
  sourceOffsetSec: number; sourceChunkCount: number; contentType: string; speakerTurnsJson: string;
  automationSourceKey: string; sourceSectionUrl: string | null; complianceScore: number; complianceReportJson: string; priority: number;
};
/** How the moment was ranked, logged as a RankDecision when it becomes a clip. */
type MomentDecision = { predictedValue: number; propensity: number; explored: boolean; featuresJson: string };
/** Highlight.clipDataJson of a moment not rendered yet. */
type StoredMoment = { clip: MomentClip; decision: MomentDecision; tags: string[] };

type RouteForPosts = {
  socialAccountId: string; hashtagsJson: string; captionTemplate: string; minComplianceScore: number;
  socialAccount: { platform: string; integrationMode: string };
};

/**
 * One post per routing rule that may receive this clip: its caption passes the creator's rules and the rule's
 * minimum score, its campaign allows the platform, and the platform takes a clip this long with this caption.
 */
export function routePostsFor(params: {
  workspaceId: string; clipId: string; title: string; transcript: string; durationSec: number; tags: readonly string[];
  routes: readonly RouteForPosts[]; evaluate: (transcript: string, caption?: string) => { passed: boolean; score: number };
  campaignPlatforms: ReadonlySet<string> | null;
  /** Only these accounts (clipping a moment for chosen accounts); all routed accounts otherwise. */
  accountIds?: readonly string[];
  /** SCHEDULED with a time posts once the clip is rendered (a person already approved it). */
  status?: 'AWAITING_APPROVAL' | 'SCHEDULED'; scheduledFor?: Date | null;
  /** This week's trending searches that fit the clip (clipTrends); captions use them when they pass every check. */
  trends?: ClipTrends | null;
  /** The creator's name, for titles that differ per account when no trend fits. */
  creatorName: string;
  /** The kind of moment (Highlight.category), for the caption's emoji and hashtags. */
  category?: string | null | undefined;
}) {
  const { workspaceId, clipId, title, routes } = params;
  // Captions of the posts made so far: each account gets its own title and hashtags.
  const captions: string[] = [];
  return routes.flatMap((route) => {
    if (params.accountIds && !params.accountIds.includes(route.socialAccountId)) return [];
    const hashtags = [...params.tags, ...(JSON.parse(route.hashtagsJson) as string[])].map((tag) =>
      tag.startsWith('#') ? tag : `#${tag.replace(/\s+/g, '')}`);
    const platform = route.socialAccount.platform;
    const fits = (caption: string) => {
      const check = params.evaluate(params.transcript, caption);
      return check.passed && check.score >= route.minComplianceScore
        && validatePostForPlatform({ platform, durationSec: params.durationSec, captionText: caption }).valid;
    };
    // A trend caption the creator's rules or the platform would refuse falls back to the plain caption.
    const { captionText } = postCaption({ template: route.captionTemplate, title, tags: hashtags, platform, clipId, trends: params.trends, accept: fits, transcript: params.transcript,
      otherCaptions: captions, creatorName: params.creatorName, category: params.category });
    const report = params.evaluate(params.transcript, captionText);
    if (!report.passed || report.score < route.minComplianceScore) return [];
    if (params.campaignPlatforms && !params.campaignPlatforms.has(platform)) return [];
    // Per destination: a clip longer than the platform takes, or a caption it rejects, gets no post there
    // (instead of a post that can only fail when it goes out).
    if (!validatePostForPlatform({ platform, durationSec: params.durationSec, captionText }).valid) return [];
    captions.push(captionText);
    return [{
      workspaceId, socialAccountId: route.socialAccountId, platform: route.socialAccount.platform,
      idempotencyKey: `clip-${clipId}-acct-${route.socialAccountId}`,
      captionText, status: params.status ?? 'AWAITING_APPROVAL', executionMode: route.socialAccount.integrationMode,
      ...(params.status === 'SCHEDULED' ? { scheduledFor: params.scheduledFor ?? new Date() } : {}),
    }];
  });
}

export type ClipMomentResult =
  | { ok: true; clipId: string; created: boolean; posts: number }
  | { ok: false; status: number; error: string };

/**
 * Turn one moment found by analysis into a clip and queue its render (moments-first clipping). The clip is charged
 * to the monthly quota now. With `post`, the person's click is the approval: the clip is approved at once and its
 * posts are scheduled (now, or at `scheduledFor`), so they go out as soon as the render is done and passes its checks.
 * Clicking a moment that is already a clip returns that clip.
 */
export async function clipMoment(prisma: PrismaClient, params: {
  workspaceId: string; highlightId: string; post?: boolean; accountIds?: readonly string[]; scheduledFor?: Date | null;
}): Promise<ClipMomentResult> {
  const { workspaceId, highlightId } = params;
  const moment = await prisma.highlight.findFirst({
    where: { id: highlightId, workspaceId },
    include: { channelVideo: { include: { creator: { include: { routes: { where: { enabled: true }, include: { socialAccount: true } } } } } } },
  });
  if (!moment) return { ok: false, status: 404, error: 'That moment no longer exists.' };
  if (moment.clipId) return { ok: true, clipId: moment.clipId, created: false, posts: 0 };
  let stored: StoredMoment | null = null;
  try { stored = moment.clipDataJson ? JSON.parse(moment.clipDataJson) as StoredMoment : null; } catch { stored = null; }
  if (!stored?.clip) return { ok: false, status: 409, error: 'This moment can no longer be clipped. Find moments in the video again.' };
  const { clip, decision, tags } = stored;
  const video = moment.channelVideo;
  const creator = video.creator;
  const { evaluate } = creatorCompliance(creator);
  const now = new Date();
  const clipId = moment.id;
  // Accounts picked by hand need no posting rule: a rule's hashtags and wording are used when there is one.
  const picked = params.post && params.accountIds?.length ? [...new Set(params.accountIds)] : null;
  let routes: readonly RouteForPosts[] = creator.routes;
  if (picked) {
    const accounts = await prisma.socialAccount.findMany({ where: { workspaceId, id: { in: picked } } });
    if (accounts.length !== picked.length) return { ok: false, status: 404, error: 'One of those accounts is no longer connected to this workspace.' };
    const signedOut = accounts.find((account) => account.status !== 'CONNECTED');
    if (signedOut) return { ok: false, status: 409, error: `Sign in to ${signedOut.accountHandle} again before posting to it.` };
    routes = picked.map((id) => {
      const rule = creator.routes.find((route) => route.socialAccountId === id);
      return {
        socialAccountId: id, hashtagsJson: rule?.hashtagsJson ?? '[]', captionTemplate: rule?.captionTemplate ?? '{hook} {tags}',
        minComplianceScore: 0, socialAccount: accounts.find((account) => account.id === id)!,
      };
    });
  }
  // A click waits for no lookup: cached trends only (a missing week is fetched in the background).
  const trends = clipTrends(await creatorTrends(prisma, creator, { wait: false }),
    { transcript: clip.transcript, title: clip.title, category: moment.category }, creator);
  await ensureCurrentBillingPeriod(prisma, workspaceId);
  try {
    return await prisma.$transaction(async (tx) => {
      // Claim the moment first: a second click (or another tab) finds it taken and gets the same clip.
      const claimed = await tx.highlight.updateMany({ where: { id: moment.id, clipId: null }, data: { clipId: null } });
      if (!claimed.count) return { ok: true as const, clipId, created: false, posts: 0 };
      const campaignPlatforms = await allowedPlatforms(tx, workspaceId, creator.id);
      const posts = routePostsFor({
        workspaceId, clipId, title: clip.title, transcript: clip.transcript, durationSec: clip.durationSec, tags,
        routes, evaluate, campaignPlatforms, trends, creatorName: creator.displayName, category: moment.category,
        ...(params.accountIds?.length ? { accountIds: params.accountIds } : {}),
        ...(params.post ? { status: 'SCHEDULED' as const, scheduledFor: params.scheduledFor ?? now } : {}),
      });
      // Nothing is charged or approved for a clip that could not be posted anywhere the person picked.
      if (picked && !posts.length) {
        return { ok: false as const, status: 409, error: 'None of these accounts can take this clip: it is too long for them, or your brand or campaign rules do not allow it. Choose other accounts, or use Clip only.' };
      }
      if (!await reserveClipQuota(tx, workspaceId, await lapsedClipCeiling(tx, workspaceId))) {
        return { ok: false as const, status: 402, error: 'The monthly clip limit is used up. Upgrade the plan to make more clips.' };
      }
      const data = {
        ...clip, quotaChargedAt: now, createdAt: now, executionStatus: 'QUEUED', compliancePassed: true,
        approvalStatus: params.post ? 'APPROVED' : 'AWAITING_APPROVAL', approvedAt: params.post ? now : null,
      };
      // Clipped again after it was stopped (cancelClip): the same clip starts over, with new posts.
      const again = await tx.clipJob.updateMany({
        where: { id: clipId, workspaceId, executionStatus: 'CANCELLED', outputMp4Path: null },
        data: {
          ...data, archivedAt: null, renderAttempts: 0, renderLeaseAt: null, errorMessage: null, qualityIssue: null, framingMode: 'AUTO',
          campaignStatus: null, campaignEvaluatedAt: null, campaignAutoPublish: false, executionLogsJson: '[]',
        },
      });
      if (again.count) {
        await tx.publishPost.deleteMany({ where: { clipJobId: clipId, externalPostId: null } });
        await tx.rankDecision.deleteMany({ where: { clipId, stage: 'CHOOSE' } });
        for (const { workspaceId: _workspaceId, socialAccountId, ...post } of posts) {
          await tx.publishPost.create({ data: { ...post, workspaceId, socialAccountId, clipJobId: clipId } });
        }
      } else {
        await tx.clipJob.create({
          data: { ...data, id: clipId, workspaceId, creatorId: creator.id, sourceVideoId: video.id, publishPosts: { create: posts } },
        });
      }
      await tx.highlight.update({ where: { id: moment.id }, data: { clipId } });
      await tx.rankDecision.create({ data: { workspaceId, clipId, stage: 'CHOOSE', policyVersion: RANKING_POLICY_VERSION, ...decision } });
      // The first clip of the recording is its link to Review; later ones keep it. Not while the recording is still
      // being checked (a first pass's moments can be clipped meanwhile): a linked recording leaves the analysis queue.
      // Nor while the broadcast is still live: the monitor moves a live broadcast on only while it has no clip job.
      await tx.channelVideo.updateMany({ where: { id: video.id, clipJobId: null, detectionStatus: { notIn: ['DETECTED', 'LIVE', 'FINALIZING'] } },
        data: { clipJobId: clipId } });
      return { ok: true as const, clipId, created: true, posts: posts.length };
    });
  } catch (error) {
    // Two clicks at the same moment: the clip already exists.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return { ok: true, clipId, created: false, posts: 0 };
    throw error;
  }
}

/**
 * Retrying a clip that was stopped takes it out of the archive and its moment off the list again (the moment has the
 * clip's ID), so one moment is never both a clip being made and free to pick.
 */
export async function reclaimMoment(tx: Prisma.TransactionClient, clip: Pick<ClipJob, 'id' | 'workspaceId' | 'executionStatus' | 'archivedAt'>) {
  if (clip.executionStatus !== 'CANCELLED' || !clip.archivedAt) return;
  const taken = await tx.highlight.updateMany({ where: { id: clip.id, workspaceId: clip.workspaceId, clipId: null }, data: { clipId: clip.id } });
  if (taken.count) await tx.clipJob.update({ where: { id: clip.id }, data: { archivedAt: null } });
}

/** Render states of a clip that is still being made. */
export const BEING_MADE = ['PENDING', 'QUEUED', 'RUNNING'];

/**
 * Stops a clip. One that is still waiting or being made gives its monthly clip back, its posts are called off, and a
 * moment it came from goes back on the list to be clipped again (the clip itself is put away in the archive). A
 * render already running is not interrupted: its result is thrown away, because every write that ends a render
 * requires the clip to be RUNNING still. Returns null when the clip finished meanwhile.
 */
export async function cancelClip(prisma: PrismaClient, clip: ClipJob, actor: string) {
  const making = BEING_MADE.includes(clip.executionStatus) && !clip.outputMp4Path;
  const logs = [...JSON.parse(clip.executionLogsJson) as string[], `[${new Date().toISOString()}] CANCELLED by user ${actor}`];
  return prisma.$transaction(async (tx) => {
    const cancelled = await tx.clipJob.updateMany({
      // Only from the state read before: a clip that finished since then is not cancelled (and so not refunded) on
      // stale facts. Waiting or already started is the same to the person stopping it.
      where: { id: clip.id, executionStatus: making ? { in: BEING_MADE } : clip.executionStatus, outputMp4Path: clip.outputMp4Path },
      data: { executionStatus: 'CANCELLED', approvalStatus: 'REJECTED', approvedAt: null, executionLogsJson: JSON.stringify(logs) },
    });
    if (!cancelled.count) return null;
    // A COMPLETED clip keeps its charge, also a sandbox clip that never needed media.
    if (making || (!clip.outputMp4Path && ['FAILED', 'TIMED_OUT'].includes(clip.executionStatus))) await refundClipQuota(tx, clip);
    await tx.publishPost.updateMany({
      where: { clipJobId: clip.id, workspaceId: clip.workspaceId, status: { in: ['AWAITING_APPROVAL', 'SCHEDULED', 'FAILED'] }, externalPostId: null },
      data: { status: 'BLOCKED', errorMessage: 'Execution cancelled by user.' },
    });
    const returned = making ? await tx.highlight.updateMany({
      where: { clipId: clip.id, workspaceId: clip.workspaceId, clipDataJson: { not: null } }, data: { clipId: null },
    }) : { count: 0 };
    if (returned.count) {
      await tx.clipJob.update({ where: { id: clip.id }, data: { archivedAt: new Date() } });
      await tx.channelVideo.updateMany({ where: { workspaceId: clip.workspaceId, clipJobId: clip.id }, data: { clipJobId: null } });
    }
    if (making && clip.sourceVideoId) await refreshSourceStatus(tx, clip, 'SKIPPED');
    return { clip: await tx.clipJob.findUniqueOrThrow({ where: { id: clip.id } }), logs, backToMoments: returned.count > 0 };
  });
}

/** Tries (analysisRetryDelayMs apart) before a recording the platform never returns is given up on. */
export const UNREACHABLE_MAX_TRIES = 6;

/**
 * Generic quality for shared analyses: no workspace's rules may shape what every workspace can see. With
 * RULES_CONTENT_SIGNAL=on, what the words say (laughter, surprise, a story, stakes) adds to it (content-signal.ts).
 */
const SHARED_SCORE = sharedScore(50);
/** Shared analyses keep this many candidates per clip slot so each workspace can choose under its own rules. */
const SHARED_CANDIDATE_POOL = 3;

export type SharedAnalysisResult =
  | { status: 'READY'; manifest: SourceTranscript; cost: Record<string, unknown>; cacheHit: boolean; partial?: boolean }
  | { status: 'BUSY' }
  | { status: 'NOT_READY'; reason: string; unreachable?: boolean; blocked?: boolean; permanent?: boolean }
  | { status: 'TOO_LONG'; durationSec: number };

/** Storage prefix for one public recording's shared analysis. IDs are platform video IDs (letters, digits, - _). */
/**
 * Version of the analysis a shared recording was made with. A stored analysis from an older version is made again on
 * its next use, so engine improvements (story-length clips, caption words kept when refining) reach recordings that
 * were already analysed. Raise it only when the analysis output changes in a way people would see.
 */
export const ANALYSIS_ENGINE_VERSION = 2;

/** Whether a stored analysis cost record was made by the current engine. Pure. */
export function analysisIsCurrent(costJson: string | null | undefined) {
  try {
    return Number((JSON.parse(costJson ?? '{}') as { engineVersion?: unknown }).engineVersion ?? 1) >= ANALYSIS_ENGINE_VERSION;
  } catch {
    return false;
  }
}

export function sharedRecordingPrefix(platform: string, externalVideoId: string, spokenLanguage: string) {
  const safe = (value: string) => value.replace(/[^\w-]/g, '_').slice(0, 80);
  return `shared/recordings/${safe(platform.toLowerCase())}/${safe(externalVideoId)}/${safe(spokenLanguage)}`;
}

/** Whether the whole recording was already analysed for someone: used as it is, since reading it costs nothing. */
async function wholeAnalysisReady(prisma: PrismaClient, creator: { platform: string; spokenLanguage: string },
  source: { externalVideoId: string; partsJson: string | null }, chosen: Span | null, longestSec: number) {
  if (source.partsJson) return false;
  const ready = await prisma.recordingAnalysis.findUnique({ where: { platform_externalVideoId_spokenLanguage: {
    platform: creator.platform, externalVideoId: sharedAnalysisId(source.externalVideoId, chosen), spokenLanguage: creator.spokenLanguage,
  } } });
  return ready?.status === 'READY' && ready.durationSec > LONGEST_PART_SEC && ready.durationSec <= longestSec && analysisIsCurrent(ready.costJson);
}

/** Adds a part to the recording's transcript, so what reads it sees every part checked. Null keeps the part's own. */
async function storeMergedParts(prisma: PrismaClient, storage: S3StorageConfig, videoId: string, objectKey: string, manifest: SourceTranscript, part: Span) {
  const row = await prisma.transcript.findUnique({ where: { channelVideoId: videoId }, select: { objectKey: true } });
  const earlier = row ? await readTranscript(storage, row.objectKey) : null;
  if (!earlier) return null;
  const { slots: _slots, ...own } = manifest;
  const response = await fetch(createPresignedS3Url({ config: storage, method: 'PUT', objectKey }), {
    method: 'PUT', body: JSON.stringify(mergeParts<SourceTranscript>(earlier, { ...own, segment: part }, part)),
    headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error('Could not store the recording transcript');
  return objectKey;
}

/**
 * The stretch of a too-long recording to clip: windowSec long, placed where the most chat bursts (recording seconds)
 * fall, earliest on a tie; from the start when there are none. Null when the window is under 10 minutes. Pure.
 */
export function clipWindow(durationSec: number, windowSec: number, peaks: readonly number[] = []): { startSec: number; endSec: number } | null {
  const length = Math.floor(Math.min(windowSec, durationSec));
  if (length < 600 || durationSec <= 0) return null;
  const latest = Math.max(0, Math.floor(durationSec - length));
  const sorted = peaks.filter((p) => Number.isFinite(p) && p >= 0 && p <= durationSec).sort((a, b) => a - b);
  let bestStart = 0;
  let bestCount = -1;
  // Candidate starts: 0, and each window ending just after a peak or starting just before one.
  const candidates = new Set<number>([0]);
  for (const p of sorted) {
    candidates.add(Math.min(latest, Math.max(0, Math.floor(p - 60))));
    candidates.add(Math.min(latest, Math.max(0, Math.ceil(p - length + 60))));
  }
  for (const start of [...candidates].sort((a, b) => a - b)) {
    const count = sorted.filter((p) => p >= start && p < start + length).length;
    if (count > bestCount) { bestCount = count; bestStart = start; }
  }
  return { startSec: bestStart, endSec: bestStart + length };
}

export function sourceSegment(source: { segmentStartSec?: number | null; segmentEndSec?: number | null }) {
  const { segmentStartSec: startSec, segmentEndSec: endSec } = source;
  return typeof startSec === 'number' && typeof endSec === 'number' && endSec > startSec ? { startSec, endSec } : null;
}

/** The shared-analysis key of a recording, or of one part of it (a different part is a different analysis). */
export function sharedAnalysisId(externalVideoId: string, segment?: { startSec: number; endSec: number } | null) {
  return segment ? `${externalVideoId}@${Math.floor(segment.startSec)}-${Math.ceil(segment.endSec)}` : externalVideoId;
}

/** The shared-analysis cache id of a live broadcast's windows: never the replay's own. */
export function liveAnalysisId(externalVideoId: string) {
  return `${externalVideoId}~live`;
}

/**
 * Analyze a public recording once for every workspace that tracks it. A finished analysis is reused;
 * one in progress elsewhere returns BUSY; otherwise this worker claims the row (a lease kept alive by a
 * heartbeat) and runs the analyzer without any workspace's rules.
 */
export async function sharedAnalysis(prisma: PrismaClient, storage: S3StorageConfig, analyzer: RecordingAnalyzer, request: {
  platform: string; externalVideoId: string; spokenLanguage: string; videoUrl: string; title: string; maxRecordingSec: number;
  /** How far the scan is (0-1), for the progress shown while a recording is analysed. */
  onProgress?: (fraction: number) => void;
  /** Most moments refined on this server (AnalysisRequest.maxRefines). */
  maxRefines?: number;
  /** Allow a quick first pass (first-pass.ts): stored as PARTIAL, so the next run analyses the rest. */
  firstPass?: boolean;
  /** Plan of the workspace that runs the analysis: how deep the discovery cascade evaluates. */
  planTier?: string;
  /** A Free workspace's first video (AnalysisRequest.fastTranscription, hostedBudgetSec, onHostedAudio). */
  fastTranscription?: boolean;
  hostedBudgetSec?: number;
  onHostedAudio?: (sec: number) => void;
  /** Chat bursts during the broadcast, in recording seconds. */
  chatPeaks?: readonly number[];
  /** Moments viewers clipped on the platform, in recording seconds. */
  viewerClipPeaks?: readonly number[];
  /** Moments picked from captions alone, before the full analysis (see AnalysisRequest.onDraftMoments). */
  onDraftMoments?: (moments: DraftMoment[]) => void;
  /** Only this part of the recording; shared only with workspaces that chose the same part. */
  segment?: { startSec: number; endSec: number } | null;
  /** An uploaded file's signed storage URL (AnalysisRequest.mediaUrl). */
  mediaUrl?: string;
  /** When the platform published the recording (AnalysisRequest.publishedAtMs). */
  publishedAtMs?: number;
  /**
   * A window of a broadcast that is still live (AnalysisRequest.live). The caller passes a cache id of its own as
   * `externalVideoId` (liveAnalysisId), so the live analyses never collide with the replay's.
   */
  live?: { edgeSec: number; audioPlaylistUrl?: string; proxy?: string | null };
}): Promise<SharedAnalysisResult> {
  const analysedId = sharedAnalysisId(request.externalVideoId, request.segment);
  const key = { platform: request.platform, externalVideoId: analysedId, spokenLanguage: request.spokenLanguage };
  const prefix = sharedRecordingPrefix(request.platform, analysedId, request.spokenLanguage);
  const manifestKey = `${prefix}/transcript.json`;
  const existing = await prisma.recordingAnalysis.findUnique({ where: { platform_externalVideoId_spokenLanguage: key } });
  if (existing?.status === 'READY' && analysisIsCurrent(existing.costJson)) {
    if (existing.durationSec > request.maxRecordingSec) return { status: 'TOO_LONG', durationSec: existing.durationSec };
    const manifest = await readTranscript(storage, existing.manifestKey ?? manifestKey);
    if (manifest) return { status: 'READY', manifest, cost: JSON.parse(existing.costJson) as Record<string, unknown>, cacheHit: true };
    // The stored analysis is gone (for example a lifecycle rule removed it): analyze again.
  }
  // An analysis from an older engine is made again, but it stays the answer until the new one is ready: while another
  // worker remakes it, and if remaking fails or does not fit this workspace's plan. Nothing that worked is lost.
  const stale = existing?.status === 'READY' && !analysisIsCurrent(existing.costJson) && existing.durationSec <= request.maxRecordingSec
    ? existing : null;
  const staleResult = async (): Promise<SharedAnalysisResult | null> => {
    if (!stale) return null;
    const manifest = await readTranscript(storage, stale.manifestKey ?? manifestKey).catch(() => null);
    return manifest ? { status: 'READY', manifest, cost: JSON.parse(stale.costJson) as Record<string, unknown>, cacheHit: true } : null;
  };

  const leaseUntil = () => new Date(Date.now() + ANALYSIS_LEASE_MS);
  let rowId: string;
  if (!existing) {
    try {
      rowId = (await prisma.recordingAnalysis.create({ data: { ...key, status: 'RUNNING', leaseUntil: leaseUntil() } })).id;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return { status: 'BUSY' };
      throw error;
    }
  } else {
    const claimed = await prisma.recordingAnalysis.updateMany({
      where: { id: existing.id, OR: [{ status: { not: 'RUNNING' } }, { leaseUntil: null }, { leaseUntil: { lt: new Date() } }] },
      data: { status: 'RUNNING', leaseUntil: leaseUntil() },
    });
    if (!claimed.count) return (await staleResult()) ?? { status: 'BUSY' };
    rowId = existing.id;
  }

  const heartbeat = setInterval(() => {
    void prisma.recordingAnalysis.updateMany({ where: { id: rowId, status: 'RUNNING' }, data: { leaseUntil: leaseUntil() } }).catch(() => undefined);
  }, ANALYSIS_HEARTBEAT_MS);
  const settle = (data: Prisma.RecordingAnalysisUpdateManyMutationInput) =>
    prisma.recordingAnalysis.updateMany({ where: { id: rowId }, data: { leaseUntil: null, ...data } });
  try {
    const outcome = await analyzer({
      platform: request.platform, videoUrl: request.videoUrl, title: request.title, spokenLanguage: request.spokenLanguage,
      score: SHARED_SCORE, requiredTopics: [], bannedKeywords: [], maxRecordingSec: request.maxRecordingSec,
      candidatePool: SHARED_CANDIDATE_POOL, ...(request.onProgress ? { onProgress: request.onProgress } : {}),
      ...(request.firstPass ? { firstPass: true } : {}), ...(request.maxRefines ? { maxRefines: request.maxRefines } : {}),
      ...(request.fastTranscription ? { fastTranscription: true } : {}), ...(request.hostedBudgetSec !== undefined ? { hostedBudgetSec: request.hostedBudgetSec } : {}),
      ...(request.onHostedAudio ? { onHostedAudio: request.onHostedAudio } : {}),
      ...(request.planTier ? { planTier: request.planTier } : {}), ...(request.chatPeaks?.length ? { chatPeaks: request.chatPeaks } : {}),
      ...(request.viewerClipPeaks?.length ? { viewerClipPeaks: request.viewerClipPeaks } : {}),
      ...(request.segment ? { segment: request.segment } : {}),
      ...(request.onDraftMoments ? { onDraftMoments: request.onDraftMoments } : {}),
      ...(request.mediaUrl ? { mediaUrl: request.mediaUrl } : {}),
      ...(request.publishedAtMs ? { publishedAtMs: request.publishedAtMs } : {}),
      ...(request.live ? { live: request.live } : {}),
    }, storage, prefix);
    if (outcome.status !== 'READY' && stale) {
      const previous = await staleResult();
      if (previous) {
        await settle({ status: 'READY' });
        return previous;
      }
    }
    if (outcome.status === 'NOT_READY') {
      await settle({ status: 'PENDING' });
      return outcome;
    }
    if (outcome.status === 'TOO_LONG') {
      // Too long for this workspace's plan; another workspace with a larger plan may still claim it.
      await settle({ status: 'PENDING', durationSec: outcome.durationSec });
      return outcome;
    }
    const manifest = await readTranscript(storage, manifestKey);
    if (!manifest) throw new Error('Shared analysis output is missing');
    // A first pass is not the final analysis: PARTIAL lets the next run (of any workspace) claim it and finish it.
    await settle({ status: outcome.partial ? 'PARTIAL' : 'READY', manifestKey, durationSec: outcome.cost.recordingSec, costJson: JSON.stringify({ ...outcome.cost, engineVersion: ANALYSIS_ENGINE_VERSION }) });
    return { status: 'READY', manifest, cost: { ...outcome.cost }, cacheHit: false, ...(outcome.partial ? { partial: true } : {}) };
  } catch (error) {
    const previous = await staleResult().catch(() => null);
    if (previous) {
      console.warn('Remaking an older shared analysis failed; keeping the older one', analysedId, String(error));
      await settle({ status: 'READY' }).catch(() => undefined);
      return previous;
    }
    await settle({ status: 'FAILED' }).catch(() => undefined);
    throw error;
  } finally {
    clearInterval(heartbeat);
  }
}

/** How one workspace wants clips chosen: lengths, and quality weights when it set its own. */
export interface ChoiceProfile {
  lengths: ClipLengths;
  /** Null keeps the original ranking (model hook score plus compliance boosts). */
  weights: ScoreWeights | null;
  /** Words active campaigns ask for; mentioning one scores the campaign quality. */
  campaignTerms?: readonly string[];
}

export const DEFAULT_CHOICE: ChoiceProfile = { lengths: AUTO_CLIP_LENGTHS, weights: null };

/** Whether a candidate's length fits the workspace's range (padding adds up to a second). */
export function fitsLengths(highlight: { startSec: number; endSec: number }, lengths: ClipLengths) {
  const duration = highlight.endSec - highlight.startSec;
  return duration >= lengths.pickMinSec - 1 && duration <= longestClipSec(lengths) + 1;
}

/**
 * Whether a shared candidate may serve a workspace with these lengths. Shared analyses pick by the rules with the
 * automatic length, where the clip ends with its moment; a workspace that chose a fixed or custom length gets
 * rule picks aimed at its own target instead (its own scan in chooseForWorkspace and pickForRecording), so only
 * model-ranked candidates (with a model hook grade) that fit its range are reused for it.
 */
export function servesLengths(highlight: Pick<SelectedHighlight, 'startSec' | 'endSec' | 'scores'>, lengths: ClipLengths) {
  return fitsLengths(highlight, lengths) && (!!lengths.naturalLength || highlight.scores?.hook !== undefined);
}

/** Whole words of `text`, lower case, space separated with spaces at both ends, for phrase matching. */
function phraseText(text: string) {
  return ` ${(text.toLowerCase().match(WORD) ?? []).join(' ')} `;
}

/**
 * A hook grade for moments the rules picked (no model grade), read from their own opening: around 50 for a plain
 * one, up to 95 for one on a question, a stake or a number, down to 20 for throat-clearing. Words that say what it is
 * about raise it, vague ones lower it, and a loud moment in the first three seconds (`peaks`, recording clock) adds
 * a little. The order the rules
 * put this recording's picks in moves it by up to RULE_HOOK_ORDER, so equal openings still follow that order. It used
 * to be the order alone, which gave the first pick of every recording the same 85 whatever it opened with.
 * Model-graded moments keep their own grade (undefined here).
 */
const RULE_HOOK_ORDER = 10;
export function ruleHookScores(highlights: readonly Pick<SelectedHighlight, 'rank' | 'scores' | 'transcript' | 'startSec'>[],
  peaks: readonly number[] = []) {
  const rule = highlights.map((highlight, index) => ({ index, rank: highlight.rank }))
    .filter(({ index }) => highlights[index]!.scores?.hook === undefined)
    .sort((a, b) => b.rank - a.rank);
  const hooks: (number | undefined)[] = highlights.map(() => undefined);
  rule.forEach(({ index }, order) => {
    const nudge = rule.length === 1 ? 0 : RULE_HOOK_ORDER * (1 - 2 * (order / (rule.length - 1)));
    const { transcript, startSec } = highlights[index]!;
    const about = Math.min(5, tellingWords(transcript.trim().split(/\s+/).slice(0, 12).join(' ')));
    const loud = peaks.some((t) => t >= startSec && t < startSec + 3) ? 8 : 0;
    hooks[index] = Math.round(Math.max(20, Math.min(95, 50 + 45 * hookStrength(transcript) + 6 * (about - 2.5) + loud + nudge)));
  });
  return hooks;
}

/** The qualities computed here (topic, campaign, length) added to whatever the model scored. */
export function scoreHighlight(highlight: SelectedHighlight, report: { matchedTopics: readonly string[] }, requiredTopicCount: number,
  choice: ChoiceProfile) {
  const text = phraseText(highlight.transcript);
  const terms = (choice.campaignTerms ?? []).map(phraseText).filter((term) => term.trim());
  const scores: Partial<Record<ScoreDimension, number>> = {
    ...highlight.scores,
    duration: durationFitScore(highlight.endSec - highlight.startSec, choice.lengths),
    ...(requiredTopicCount ? { topic: Math.round((Math.min(requiredTopicCount, report.matchedTopics.length) / requiredTopicCount) * 100) } : {}),
    ...(terms.length ? { campaign: terms.some((term) => text.includes(term)) ? 100 : 0 } : {}),
  };
  return { scores, total: weightedScore(scores, choice.weights ?? DEFAULT_SCORE_WEIGHTS) };
}

/**
 * Choose one workspace's clips from a shared analysis, in memory: shared candidates that pass this
 * workspace's compliance rules and fit its clip length, ranked by its quality weights when it set them
 * (otherwise by the model's hook score, boosted by its campaign topics); then, if slots remain, the
 * rule-based scan of the shared transcript with this workspace's own scoring and lengths. At most one clip
 * per ten minutes.
 */
export function chooseForWorkspace(manifest: SourceTranscript,
  evaluate: (transcript: string) => { passed: boolean; score: number; matchedTopics: readonly string[] },
  choice: ChoiceProfile = DEFAULT_CHOICE, requiredTopicCount = 0,
  /**
   * Only the analysis's own moments, never rule picks from the captions to fill up to the clip budget. A quick first
   * pass refines just its strongest moment: filling up made two more clips with rough edges, and their renders held
   * back the second pass that refines them properly.
   */
  refinedOnly = false) {
  const limit = clipBudget(manifest);
  const score = (text: string) => {
    const report = evaluate(text);
    return report.passed ? report.score + 5 * report.matchedTopics.length : 0;
  };
  // The flow check runs here too, so analyses made before it existed get their Flow grade (it is idempotent).
  const pool = (manifest.highlights ?? []).map((highlight) => withFlow(highlight, manifest.cues)).flatMap(highlight => {
    if (!servesLengths(highlight, choice.lengths)) return [];
    const report = evaluate(highlight.transcript);
    if (!report.passed) return [];
    const rank = choice.weights && highlight.scores
      ? scoreHighlight(highlight, report, requiredTopicCount, choice).total
      : highlight.rank + 5 * report.matchedTopics.length + report.score / 10;
    return [{ ...highlight, rank }];
  }).sort((a, b) => b.rank - a.rank);
  // The shared pool holds several candidates per slot; near-repeats of a better one are not worth a clip.
  const distinct = dropNearDuplicates(pool);
  pool.splice(0, pool.length, ...distinct);
  const fallback = pool.length >= limit || refinedOnly ? [] : selectHighlights(manifest, score, undefined, choice.lengths);
  const kept: SelectedHighlight[] = [];
  for (const candidate of [...pool, ...fallback]) {
    if (kept.length >= limit) break;
    if (kept.some(other => candidate.startSec < other.endSec && other.startSec < candidate.endSec)) continue;
    kept.push(candidate);
  }
  return kept.sort((a, b) => a.startSec - b.startSec);
}

/** Picks made for this recording alone, when they may serve the workspace's lengths (servesLengths); otherwise the rule-based scan. */
export function pickForRecording(manifest: SourceTranscript, score: (text: string) => number, lengths: ClipLengths) {
  const fitting = (manifest.highlights ?? []).filter((highlight) => servesLengths(highlight, lengths));
  return fitting.length ? fitting : selectHighlights(manifest, score, undefined, lengths);
}

/**
 * Whether a transcript holds a speech-to-text loop: a word or a phrase of up to three words said five or more times in
 * a row ("very very very very very", "Pura Pura Pura Pura Pura"). Real speech repeats a word two or three times; five
 * or more is the transcriber stuck on unclear audio, and a clip of it shows broken captions.
 */
const CHANTS = /^(?:(?:ha|he|hi|ho|ah|la|na)+|no|yes|yeah|go|come on|wow|oh|bro)$/;

export function transcriptLoops(text: string): boolean {
  const words = text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
  // A phrase of n words said r times makes n * (r - 1) words in a row equal to the word n before them.
  for (let size = 1; size <= 3; size += 1) {
    let run = 0;
    for (let index = size; index < words.length; index += 1) {
      // Laughter and short calls ("ha ha ha", "no no no", "go go go") are said many times over; never a loop.
      run = words[index] === words[index - size] && !(size === 1 && CHANTS.test(words[index]!)) ? run + 1 : 0;
      if (run >= size * 4) return true;
    }
  }
  return false;
}

/** The model's moment kinds (llm-highlights.ts CATEGORIES) that answer each kind of ask. */
const STRATEGY_CATEGORIES: Readonly<Record<ContentStrategy['mode'], readonly string[]>> = {
  BEST: [], TOPICS: [], STORIES: ['STORY', 'EMOTIONAL'], TEACHING: ['INSIGHT', 'TUTORIAL'], FUNNY: ['FUNNY', 'REACTION'],
};

/** Whether a strategy changes the pick at all: the best moments of any subject is the default pick. */
export function steersPicking(strategy: ContentStrategy | null | undefined): strategy is ContentStrategy {
  return !!strategy && (strategy.mode !== 'BEST' || !!strategy.topics?.length || !!strategy.count);
}

/**
 * Re-picks a recording's moments for what the creator asked to make (strategy.ts): the analysis's own moments and a
 * fresh scan of the whole transcript, ranked by how well each fits the ask and then by its own score, without overlaps.
 * As many as the ask names, otherwise the usual one per ten minutes, but only moments that fit: an ask for ten funny
 * moments in a recording with three gets three, not seven unrelated ones. When nothing fits, the best moments are kept
 * as usual. A moment that fits gets a plain reason saying so; its words are never changed, only which are kept.
 */
export function pickForStrategy(manifest: SourceTranscript, picked: readonly SelectedHighlight[],
  score: (text: string) => number, lengths: ClipLengths, strategy: ContentStrategy): SelectedHighlight[] {
  // "One per topic" without a subject: the recording's own topics (topic-segments.ts), the strongest moment of each.
  const perTopic = strategy.mode === 'TOPICS' && !strategy.topics?.length ? topicSegments(manifest.cues) : null;
  const topicOf = (highlight: SelectedHighlight) => {
    const middle = (highlight.startSec + highlight.endSec) / 2;
    return perTopic?.findIndex((segment) => middle >= segment.startSec && middle < segment.endSec) ?? -1;
  };
  const limit = strategy.count ?? (perTopic?.length ? Math.min(perTopic.length, clipBudget(manifest) * 2) : clipBudget(manifest));
  // The scan itself is steered, so a short joke in a long talk is found as a window of its own.
  const scanned = selectHighlights(manifest, (text) => strategyScore(strategy, score(text), text), Math.max(limit * 3, clipBudget(manifest) * 3), lengths);
  const usable = [...picked, ...scanned].filter((highlight) => score(highlight.transcript) > 0 && !transcriptLoops(highlight.transcript));
  // Nothing usable to re-pick from: the analysis's own pick stands.
  if (!usable.length) return [...picked];
  const top = Math.max(1, ...usable.map((highlight) => highlight.rank));
  const keyed = usable.map((highlight) => {
    // A model that ranked the moment named its kind; when that kind is what was asked for, it counts as a good fit.
    const named = highlight.category && STRATEGY_CATEGORIES[strategy.mode].includes(highlight.category) ? 0.8 : 0;
    const fit = Math.max(strategyFit(strategy, highlight.transcript), strategy.topics?.length ? 0 : named);
    return { highlight, fit, key: fit + 0.25 * (highlight.rank / top) };
  }).sort((a, b) => b.key - a.key);
  // Near-repeats keep the better one, so the list is best first before they are dropped.
  const distinct = new Set(dropNearDuplicates(keyed.map((entry) => entry.highlight)));
  const ranked = keyed.filter((entry) => distinct.has(entry.highlight));
  const fitting = ranked.filter((entry) => entry.fit > 0);
  const label = strategy.ask ? `"${strategy.ask.slice(0, 80)}"` : STRATEGY_LABELS[strategy.mode].toLowerCase();
  const kept: SelectedHighlight[] = [];
  for (const { highlight, fit } of fitting.length ? fitting : ranked) {
    if (kept.length >= limit) break;
    if (kept.some((other) => highlight.startSec < other.endSec && other.startSec < highlight.endSec)) continue;
    if (perTopic && topicOf(highlight) >= 0 && kept.some((other) => topicOf(other) === topicOf(highlight))) continue;
    kept.push(fit >= 0.4 && !highlight.reason ? { ...highlight, reason: `Fits what you asked for: ${label}.` } : highlight);
  }
  return kept.sort((a, b) => a.startSec - b.startSec);
}

/** A workspace's choice profile and the words its active campaigns ask a creator's clips to mention. */
export async function loadChoiceProfile(prisma: PrismaClient, workspaceId: string, creatorId: string): Promise<ChoiceProfile> {
  const [profile, creator, rules] = await Promise.all([
    prisma.scoringProfile.findUnique({ where: { workspaceId } }),
    prisma.creatorAccount.findFirst({ where: { id: creatorId, workspaceId }, select: { clipLengthPreset: true } }),
    prisma.campaignRule.findMany({
      where: {
        enabled: true, type: { in: ['REQUIRED_TOPIC', 'REQUIRED_KEYWORD', 'BRAND_MENTION'] },
        campaign: { workspaceId, status: 'ACTIVE', defaultForCreatorId: null, creators: { some: { creatorId } } },
      },
      select: { configJson: true },
    }),
  ]);
  const campaignTerms = [...new Set(rules.flatMap((rule) => (JSON.parse(rule.configJson) as { terms?: string[] }).terms ?? []))];
  return {
    // A creator's own clip length (set while their first broadcast is scanned) wins over the workspace's.
    lengths: creator?.clipLengthPreset
      ? clipLengthsFor({ durationPreset: creator.clipLengthPreset })
      : clipLengthsFor(profile),
    weights: profile?.weightsJson ? { ...DEFAULT_SCORE_WEIGHTS, ...(JSON.parse(profile.weightsJson) as Partial<ScoreWeights>) } : null,
    campaignTerms,
  };
}

/** Logged with every ranking decision; bump it whenever the way clips are chosen changes (the learned model logs its own). */
export const RANKING_POLICY_VERSION = 'total-value-v1';

/** A creator's clips this recent count toward topic fatigue. */
const FATIGUE_LOOKBACK_MS = TOTAL_VALUE_WEIGHTS.fatigueWindowDays * 86_400_000;

/**
 * What valuing a recording's candidates needs besides the candidates: the creator's recent clips (for
 * fatigue), the workspace's exploration level and how many clips the monthly quota still allows.
 */
export async function valuationContext(prisma: PrismaClient, workspaceId: string, creatorId: string, now = new Date()) {
  const [workspace, recentRows] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { explorationLevel: true, monthlyClipLimit: true, clipsUsedThisPeriod: true, planTier: true } }),
    prisma.highlight.findMany({
      where: { workspaceId, clip: { creatorId }, createdAt: { gte: new Date(now.getTime() - FATIGUE_LOOKBACK_MS) }, creativeSignalsJson: { not: null } },
      select: { category: true, creativeSignalsJson: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 500,
    }),
  ]);
  const recent: RecentClip[] = recentRows.map((row) => ({
    category: row.category, topics: parseCreativeSignals(row.creativeSignalsJson)?.topics ?? [], at: row.createdAt,
  }));
  const level = (EXPLORATION_LEVELS as readonly string[]).includes(workspace?.explorationLevel ?? '') ? workspace!.explorationLevel as ExplorationLevel : 'OFF';
  const ceiling = workspace ? await lapsedClipCeiling(prisma, workspaceId, now) : null;
  const limit = workspace ? Math.min(workspace.monthlyClipLimit, ceiling ?? Infinity) : 0;
  const slots = workspace ? Math.max(0, limit - workspace.clipsUsedThisPeriod) : 0;
  return { now, recent, level, slots, priorityBoost: planPriorityBoost(workspace?.planTier) };
}

/** A model category if it is one we know, else OTHER (gameplay windows are GAMEPLAY). */
export function highlightCategory(highlight: SelectedHighlight) {
  if (highlight.category && (HIGHLIGHT_CATEGORIES as readonly string[]).includes(highlight.category)) return highlight.category;
  return highlight.contentType === 'GAMEPLAY' ? 'GAMEPLAY' : 'OTHER';
}

/** A clip waiting this long renders next whatever its Total Value, so a busy workspace never starves its weaker clips. */
export const RENDER_STARVATION_MS = 30 * 60_000;

/**
 * Automatic clips waiting to render (or whose render lease expired) in one workspace: any that have
 * waited RENDER_STARVATION_MS, oldest first; otherwise the highest Total Value first (clips without one last). With
 * `askedOnly`, only clips of recordings a person asked for.
 */
export async function readyClips(prisma: PrismaClient, workspaceId: string, take = 4, now = new Date(), askedOnly = false) {
  // Not gated on the channel's automatic clipping: pausing a channel stops new checks and analyses, but a clip
  // already chosen (and counted against the month's clips) is still rendered.
  const where = {
    workspaceId, automationSourceKey: { not: null }, ...(askedOnly ? { sourceVideo: ASKED_FOR } : {}),
    OR: [{ executionStatus: 'QUEUED' }, {
      executionStatus: 'RUNNING', renderLeaseAt: { lt: new Date(now.getTime() - RENDER_LEASE_MS) }, renderAttempts: { lt: MAX_RENDER_ATTEMPTS },
    }],
  } satisfies Prisma.ClipJobWhereInput;
  const waiting = await prisma.clipJob.findMany({
    where: { ...where, createdAt: { lt: new Date(now.getTime() - RENDER_STARVATION_MS) } }, orderBy: { createdAt: 'asc' }, take,
  });
  if (waiting.length >= take) return waiting;
  const best = await prisma.clipJob.findMany({
    where: { ...where, id: { notIn: waiting.map((clip) => clip.id) } },
    orderBy: [{ priority: { sort: 'desc', nulls: 'last' } }, { createdAt: 'asc' }], take: take - waiting.length,
  });
  return [...waiting, ...best];
}

/**
 * Rendered automatic clips whose destinations accept automatic posting: highest Total Value first, so
 * when a campaign's daily post limit cannot fit them all the best clips take the slots; then oldest first.
 */
export async function readyPosts(prisma: PrismaClient, workspaceId: string, take = 10, now = new Date(), random: () => number = Math.random) {
  if (!await autoPublishAllowed(prisma, workspaceId)) return [];
  // A wider pool than `take`, so posts competing for a campaign's daily slots are decided together.
  const candidates = await prisma.publishPost.findMany({
    where: {
      workspaceId, status: 'AWAITING_APPROVAL', socialAccount: { autoPublishApproved: true },
      // Never before a time someone picked for it.
      OR: [{ scheduledFor: null }, { scheduledFor: { lte: now } }],
      clipJob: {
        automationSourceKey: { not: null }, executionStatus: 'COMPLETED', compliancePassed: true,
        // Only approved clips post: by a person, or by Autopilot once its review window has passed.
        approvalStatus: 'APPROVED', creator: { autoMonitorEnabled: true },
      },
    },
    orderBy: [{ clipJob: { priority: { sort: 'desc', nulls: 'last' } } }, { createdAt: 'asc' }], take: take * 3,
    select: {
      id: true, platform: true,
      clipJob: { select: { id: true, creatorId: true, priority: true, complianceScore: true, highlight: { select: { totalScore: true } } } },
    },
  });
  const ordered = await rankPostsForPublishing(prisma, workspaceId, candidates, now, random);
  return ordered.slice(0, take).map((id) => ({ id }));
}

/**
 * Run every kind of automatic work for one workspace in sequence. The worker pool calls the task
 * functions above directly; this remains for single-process use and tests.
 */
export async function processWorkspaceSources(
  prisma: PrismaClient,
  workspaceId: string,
  storage: S3StorageConfig,
  analyzer?: RecordingAnalyzer,
) {
  let analyzed = false;
  for (const { id } of await readySources(prisma, workspaceId)) {
    // Analysis is the expensive step: one recording per pass, so other workspaces get their turn.
    const source = await prisma.channelVideo.findUnique({ where: { id }, select: { videoUrl: true, creator: { select: { platform: true } } } });
    const needsAnalyzer = !!analyzer && !!source && isCreatorPlatformUrl(source.creator.platform, source.videoUrl);
    if (needsAnalyzer && analyzed) continue;
    if (await analyzeSource(prisma, id, storage, analyzer) && needsAnalyzer) analyzed = true;
  }
  for (const clip of await readyClips(prisma, workspaceId)) await renderStoredClip(prisma, clip, storage);
  await autoApproveClips(prisma, workspaceId);
  for (const post of await readyPosts(prisma, workspaceId)) await publishClipPost(prisma, post.id, workspaceId);
}
