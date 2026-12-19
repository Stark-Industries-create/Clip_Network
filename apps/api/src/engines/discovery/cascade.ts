import type { TimedSpeechCue } from '@clip-network/clip-engine';
import type { ScoreDimension } from '@clip-network/shared';
import { classifySegment, padToPauses, type AudioPause, type SelectedHighlight } from '../editing/source-automation.js';
import { shiftCue, trimFillerEdges } from '../editing/clip-context.js';
import { runPool } from '../../services/run-pool.js';
import { BOILERPLATE, generateCandidates, mmrSelect, type Candidate, type LengthBand, type SignalMarkers } from './candidates.js';
import {
  buildDeepEvalMessages, buildPairMessages, buildShortlistMessages, makeChat, parseDeepEval, parsePair, parseShortlist, qualityScore, roundRobin,
  type ChatFn, type DeepEvaluation, type JudgeConfig, type ModelUsage, type RubricScores,
} from './judge.js';
import { topicSegments } from './topic-segments.js';

/**
 * The highlight discovery cascade (docs/HIGHLIGHT_DISCOVERY_PLAN.md, D2-D4, D8): topic segments and a
 * wide candidate pool (cheap), a shortlist scored by a fast model and diversified with MMR, a deep
 * evaluation of the best with a minute of context on either side (new edges, standalone check, evidence),
 * and a both-order pairwise tournament for the top. How deep it goes depends on the plan tier; without a
 * model configured it stops after the shortlist and ranks by the cheap prior. Turned on by
 * DISCOVERY_CASCADE=on; off, analysis is unchanged.
 */

export const DISCOVERY_TIER_NAMES = ['FREE', 'STARTER', 'PRO', 'ENTERPRISE'] as const;
export type DiscoveryTier = (typeof DISCOVERY_TIER_NAMES)[number];

export interface TierSettings {
  /** Shortlist size per hour of recording, with a floor and a ceiling. */
  shortlistPerHour: number;
  shortlistMin: number;
  shortlistMax: number;
  /** Moments given the deep evaluation. */
  deepEval: number;
  /** Moments compared in the pairwise tournament (0 or 1: none). */
  tournament: number;
}

/** Free gets the same candidates and shortlist, with a shallower judge; every tier sees every moment found. */
export const DISCOVERY_TIERS: Readonly<Record<DiscoveryTier, TierSettings>> = {
  FREE: { shortlistPerHour: 10, shortlistMin: 15, shortlistMax: 30, deepEval: 8, tournament: 0 },
  STARTER: { shortlistPerHour: 12, shortlistMin: 20, shortlistMax: 40, deepEval: 15, tournament: 6 },
  PRO: { shortlistPerHour: 15, shortlistMin: 30, shortlistMax: 50, deepEval: 25, tournament: 10 },
  ENTERPRISE: { shortlistPerHour: 15, shortlistMin: 30, shortlistMax: 50, deepEval: 25, tournament: 10 },
};

export function discoveryTierFor(planTier: string | null | undefined): DiscoveryTier {
  return (DISCOVERY_TIER_NAMES as readonly string[]).includes(planTier ?? '') ? planTier as DiscoveryTier : 'FREE';
}

export function cascadeEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env['DISCOVERY_CASCADE']?.trim().toLowerCase() === 'on';
}

/** USD per million tokens, from DISCOVERY_MODEL_PRICES: {"<model>":{"input":0.25,"output":1.5}}. */
export type ModelPrices = Record<string, { input: number; output: number }>;

export function modelPrices(env: NodeJS.ProcessEnv = process.env): ModelPrices {
  try {
    const raw = JSON.parse(env['DISCOVERY_MODEL_PRICES'] ?? '{}') as Record<string, { input?: unknown; output?: unknown }>;
    return Object.fromEntries(Object.entries(raw).flatMap(([model, p]) =>
      Number.isFinite(Number(p?.input)) && Number.isFinite(Number(p?.output)) ? [[model, { input: Number(p.input), output: Number(p.output) }]] : []));
  } catch {
    return {};
  }
}

/** Dollar cost of the model calls; null when a model used has no price configured. */
export function usdFor(usage: readonly ModelUsage[], prices: ModelPrices): number | null {
  let usd = 0;
  for (const u of usage) {
    const price = prices[u.model];
    if (!price) return u.calls ? null : usd;
    usd += (u.inputTokens * price.input + u.outputTokens * price.output) / 1e6;
  }
  return Math.round(usd * 1e5) / 1e5;
}

/**
 * Totals over stored analysis cost records (ChannelVideo.analysisCostJson): how many analyses, recording
 * hours, average wall time per recording hour, model tokens, cascade dollars (only where every model had a
 * price) and how the moments were ranked.
 */
export function summarizeAnalysisCosts(records: readonly string[]) {
  let analyses = 0, recordingSec = 0, wallSec = 0, timed = 0, inputTokens = 0, outputTokens = 0, usd = 0, priced = 0;
  const rankedBy: Record<string, number> = {};
  for (const json of records) {
    let cost: Record<string, unknown>;
    try { cost = JSON.parse(json) as Record<string, unknown>; } catch { continue; }
    if (!cost || typeof cost !== 'object' || typeof cost['recordingSec'] !== 'number') continue;
    analyses++;
    recordingSec += cost['recordingSec'] as number;
    if (typeof cost['wallSec'] === 'number' && (cost['recordingSec'] as number) > 0) { wallSec += cost['wallSec'] as number; timed += cost['recordingSec'] as number; }
    inputTokens += typeof cost['llmInputTokens'] === 'number' ? cost['llmInputTokens'] : 0;
    outputTokens += typeof cost['llmOutputTokens'] === 'number' ? cost['llmOutputTokens'] : 0;
    const discovery = cost['discovery'] as { usd?: unknown } | undefined;
    if (typeof discovery?.usd === 'number') { usd += discovery.usd; priced++; }
    const by = typeof cost['rankedBy'] === 'string' ? cost['rankedBy'] : 'UNKNOWN';
    rankedBy[by] = (rankedBy[by] ?? 0) + 1;
  }
  return {
    analyses, recordingHours: Math.round((recordingSec / 3600) * 10) / 10,
    wallSecPerRecordingHour: timed ? Math.round(wallSec / (timed / 3600)) : null,
    llmInputTokens: inputTokens, llmOutputTokens: outputTokens,
    discoveryUsd: priced ? Math.round(usd * 100) / 100 : null, discoveryUsdPerRecordingHour: priced && recordingSec ? Math.round((usd / (recordingSec / 3600)) * 1000) / 1000 : null,
    pricedAnalyses: priced, rankedBy,
  };
}

export interface CascadeInput {
  cues: readonly TimedSpeechCue[];
  durationSec: number;
  markers: SignalMarkers;
  pauses: readonly AudioPause[];
  band: LengthBand;
  /** Compliance and quality gate from the analysis request: 0 means the moment may not be clipped. */
  score: (text: string) => number;
  tier: DiscoveryTier;
  /** Model access; null runs the cheap stages only. */
  judge: JudgeConfig | null;
  /** Replaces the HTTP model calls (tests). */
  chat?: ChatFn;
  prices?: ModelPrices;
  /** Moments returned, best first. */
  maxResults: number;
  signal?: AbortSignal;
}

export interface CascadeCost {
  segments: number;
  candidates: number;
  shortlisted: number;
  evaluated: number;
  tournament: number;
  /** Share of tournament pairs that gave the same answer in both orders. */
  consistency: number | null;
  models: ModelUsage[];
  usd: number | null;
  ms: Record<string, number>;
}

/** Reaction strength 0-100 from signals: viewer clips, laughter and replays count most. */
export function signalReaction(signals: Candidate['signals']) {
  return Math.min(100, 40 * (signals.clipped ?? 0) + 40 * signals.reactions + 30 * signals.replayed + 30 * signals.chat + 10 * signals.loud);
}

interface Scored extends Candidate {
  rubric: RubricScores;
  relevance: number;
  quality: number;
  deep?: DeepEvaluation;
  points?: number;
}

const DEEP_CONTEXT_SEC = 60;
/** Candidates per shortlist call: fewer, larger calls (each answer is about 50 tokens per candidate). */
const SHORTLIST_BATCH = 24;
/** Answer caps (tokens): the shortlist per candidate, one deep evaluation, one pair verdict. */
const SHORTLIST_TOKENS_EACH = 70;
const DEEP_EVAL_TOKENS = 700;
const PAIR_TOKENS = 20;

export async function discoverHighlights(input: CascadeInput): Promise<{ highlights: SelectedHighlight[]; cost: CascadeCost }> {
  const t0 = Date.now();
  const ms: Record<string, number> = {};
  const lap = (name: string, since: number) => { ms[name] = Date.now() - since; return Date.now(); };
  const settings = DISCOVERY_TIERS[input.tier];
  const usage = new Map<string, ModelUsage>();
  const chat = input.chat ?? (input.judge ? makeChat(input.judge, usage, input.signal) : null);
  const fast = input.judge?.fastModel ?? 'fast';
  const judgeModel = input.judge?.judgeModel ?? 'judge';
  const { cues, durationSec, band } = input;

  // D2: segments and candidates.
  let t = Date.now();
  const segments = topicSegments(cues);
  // Intros, sign-offs and sponsor reads never reach a model: no tokens spent judging them.
  const candidates = generateCandidates(cues, segments, input.markers, { band, durationSec })
    .filter((c) => input.score(c.text) > 0 && !BOILERPLATE.test(c.text));
  t = lap('candidates', t);

  // D3: shortlist. A fast model scores every candidate when available; MMR keeps the best distinct ones.
  const scored: Scored[] = candidates.map((c) => ({ ...c, rubric: { reaction: signalReaction(c.signals) }, relevance: c.prior, quality: c.prior * 100 }));
  if (chat && scored.length) {
    const batches: number[][] = [];
    for (let i = 0; i < scored.length; i += SHORTLIST_BATCH) batches.push(scored.slice(i, i + SHORTLIST_BATCH).map((_, j) => i + j));
    await runPool(batches, 4, async (ids, b) => {
      try {
        const answer = await chat(fast, buildShortlistMessages(ids.map((id) => ({ id, text: scored[id]!.text })), b + 1), 60 + ids.length * SHORTLIST_TOKENS_EACH);
        for (const [id, rubric] of parseShortlist(answer, ids)) {
          const s = scored[id]!;
          s.rubric = { ...rubric, reaction: Math.max(rubric.reaction ?? 0, s.rubric.reaction ?? 0) };
          s.quality = qualityScore(s.rubric);
          s.relevance = 0.6 * (s.quality / 100) + 0.4 * s.prior;
        }
      } catch (error) {
        if (input.signal?.aborted) throw error;
      }
    });
  }
  const shortlistSize = Math.min(settings.shortlistMax, Math.max(settings.shortlistMin, Math.ceil((durationSec / 3600) * settings.shortlistPerHour)));
  const shortlist = mmrSelect(scored, scored.map((s) => s.relevance), shortlistSize) as Scored[];
  t = lap('shortlist', t);

  // D4: deep evaluation with context, new edges.
  const evaluate = chat ? [...shortlist].sort((a, b) => b.relevance - a.relevance).slice(0, settings.deepEval) : [];
  await runPool(evaluate, 4, async (s, i) => {
    const fromLine = Math.max(0, cues.findIndex((c) => c.endSec >= s.startSec - DEEP_CONTEXT_SEC));
    let toLine = s.lastCue;
    while (toLine + 1 < cues.length && cues[toLine + 1]!.startSec <= s.endSec + DEEP_CONTEXT_SEC) toLine++;
    try {
      const deep = parseDeepEval(await chat!(judgeModel, buildDeepEvalMessages(cues, fromLine, toLine, s, band, i + 101), DEEP_EVAL_TOKENS), fromLine, toLine);
      if (!deep) return;
      s.deep = deep;
      const startSec = cues[deep.firstLine]!.startSec;
      const endSec = cues[deep.lastLine]!.endSec;
      // The model's edges only when they keep the clip within the allowed length.
      if (endSec - startSec >= band.minSec && endSec - startSec <= band.maxSec) {
        Object.assign(s, { firstCue: deep.firstLine, lastCue: deep.lastLine, startSec, endSec,
          text: cues.slice(deep.firstLine, deep.lastLine + 1).map((c) => c.text.trim()).join(' ') });
      }
      const rubric: RubricScores = { ...s.rubric, ...deep.scores, reaction: Math.max(deep.scores.reaction ?? 0, signalReaction(s.signals)) };
      // A moment that needs earlier context, or does not stand alone, cannot score well on context.
      if (!deep.standalone || deep.needsContext) rubric.context = Math.min(rubric.context ?? 40, 40);
      s.rubric = rubric;
      s.quality = qualityScore(rubric) - (deep.deadAir ? 5 : 0);
    } catch (error) {
      if (input.signal?.aborted) throw error;
    }
  });
  t = lap('deepEval', t);

  // Final order: quality (model) or prior (no model), then the tournament for the top.
  const ranked = [...shortlist].sort((a, b) => b.quality - a.quality || a.startSec - b.startSec)
    // Deep evaluation moves edges, so two picks can now overlap; clips of one recording never share footage.
    .filter((s, i, all) => input.score(s.text) > 0 && !all.slice(0, i).some((o) => s.startSec < o.endSec && o.startSec < s.endSec));
  let consistency: number | null = null;
  const top = chat && settings.tournament > 1 ? ranked.slice(0, settings.tournament) : [];
  if (top.length > 1) {
    try {
      const result = await roundRobin(top.map((s) => s.text), async (a, b) => parsePair(await chat!(judgeModel, buildPairMessages(a, b), PAIR_TOKENS)));
      consistency = result.consistency;
      top.forEach((s, i) => { s.points = result.points[i]!; });
      // Tournament points move a moment by up to 10 quality points.
      for (const s of top) s.quality += 10 * (s.points! / (top.length - 1));
      ranked.sort((a, b) => b.quality - a.quality || a.startSec - b.startSec);
    } catch (error) {
      if (input.signal?.aborted) throw error;
    }
  }
  lap('tournament', t);

  const highlights = ranked.slice(0, input.maxResults).map((s) => toHighlight(s, cues, durationSec, input));
  const models = [...usage.values()];
  ms['total'] = Date.now() - t0;
  return {
    highlights,
    cost: {
      segments: segments.length, candidates: candidates.length, shortlisted: shortlist.length, evaluated: evaluate.filter((s) => s.deep).length,
      tournament: top.length > 1 ? top.length : 0, consistency, models, usd: usdFor(models, input.prices ?? {}), ms,
    },
  };
}

function toHighlight(s: Scored, cues: readonly TimedSpeechCue[], durationSec: number, input: CascadeInput): SelectedHighlight {
  const scores: Partial<Record<ScoreDimension, number>> = {};
  const r = s.rubric;
  if (r.hook !== undefined) scores.hook = r.hook;
  if (r.entertainment !== undefined) scores.entertainment = r.entertainment;
  if (r.story !== undefined) scores.story = r.story;
  if (r.shareability !== undefined) scores.shareability = r.shareability;
  if (r.reaction !== undefined) scores.reaction = r.reaction;
  if (r.context !== undefined) scores.context = r.context;
  if (r.visual !== undefined) scores.visual = r.visual;
  const window = cues.slice(s.firstCue, s.lastCue + 1);
  const evidence = s.deep?.evidence ?? {};
  const reasons = {
    ...(evidence.hook ? { hook: `“${evidence.hook}”` } : {}),
    ...(s.deep ? { flow: s.deep.standalone && !s.deep.needsContext ? 'Makes sense on its own.' : 'Needs context from earlier in the recording.' } : {}),
    ...(evidence.story ?? evidence.entertainment ? { value: `“${evidence.story ?? evidence.entertainment}”` } : {}),
    ...(evidence.shareability ? { trend: `“${evidence.shareability}”` } : {}),
  };
  const highlight: SelectedHighlight = {
    startSec: s.startSec, endSec: s.endSec, transcript: s.text, rank: Math.round(s.quality * 10) / 10,
    contentType: classifySegment(cues, s.startSec, s.endSec, input.markers.loud ?? []),
    cues: window.map((c) => shiftCue(c, -s.startSec)),
    scores,
    ...(s.deep?.category ? { category: s.deep.category } : {}),
    ...(s.deep?.title ? { title: s.deep.title } : {}),
    ...(s.deep?.reason ? { reason: s.deep.reason } : {}),
    ...(Object.keys(reasons).length ? { reasons } : {}),
  };
  return padToPauses(trimFillerEdges(highlight, input.band.minSec), cues, durationSec, input.pauses, input.band.maxSec);
}
