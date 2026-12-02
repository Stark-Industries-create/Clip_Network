import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type { TimedSpeechCue } from '@clip-network/clip-engine';
import { topicSegments } from '../engines/discovery/topic-segments.js';
import { generateCandidates, mmrSelect, sentenceRanges, tfidfVectors, cosineSimilarity } from '../engines/discovery/candidates.js';
import {
  buildShortlistMessages, getJudgeConfig, parseDeepEval, parsePair, parseShortlist, qualityScore, roundRobin, type ChatFn,
} from '../engines/discovery/judge.js';
import {
  cascadeEnabled, discoverHighlights, discoveryTierFor, modelPrices, summarizeAnalysisCosts, usdFor,
} from '../engines/discovery/cascade.js';
import { bucketMessages, chatBursts, registerChatActivityRoutes } from '../services/chat-activity.js';
import { validatePostForPlatform } from '../integrations/publishing.js';

const BAND = { minSec: 10, targetSec: 24, maxSec: 60 };

/** A transcript: 4-second sentences, cooking talk for the first half, football for the second. */
function recording(minutes = 30): TimedSpeechCue[] {
  const cooking = ['The pasta sauce needs fresh tomatoes and garlic.', 'Simmer the tomatoes slowly with basil.', 'Garlic burns fast so keep the heat low.',
    'My grandmother cooked this sauce every Sunday.', 'Taste the sauce before you add salt.'];
  const football = ['The striker scored a late goal in the match.', 'The goalkeeper saved a penalty in the final.', 'The referee showed a red card to the defender.',
    'Fans sang the whole match in the stadium.', 'The coach changed formation at half time.'];
  const cues: TimedSpeechCue[] = [];
  const total = (minutes * 60) / 4;
  for (let i = 0; i < total; i++) {
    const pool = i < total / 2 ? cooking : football;
    cues.push({ startSec: i * 4, endSec: i * 4 + 3.6, text: pool[i % pool.length]! });
  }
  return cues;
}

describe('Topic segments and candidates', () => {
  it('splits a recording where the vocabulary changes, and at long silences', () => {
    const cues = recording();
    const segments = topicSegments(cues);
    expect(segments.length).toBeGreaterThanOrEqual(2);
    // A boundary lands near the switch at 15 minutes.
    expect(segments.some((s) => Math.abs(s.startSec - 900) <= 120)).toBe(true);
    expect(segments[0]!.startSec).toBe(0);
    expect(segments.at(-1)!.endSec).toBe(cues.at(-1)!.endSec);
    const gap = [...cues.slice(0, 40), ...cues.slice(40, 80).map((c) => ({ ...c, startSec: c.startSec + 30, endSec: c.endSec + 30 }))];
    expect(topicSegments(gap, { minSegmentSec: 30 }).some((s) => s.firstCue === 40)).toBe(true);
    expect(topicSegments([])).toEqual([]);
  });

  it('makes sentence windows inside the length band and windows around reactions, more for longer recordings', () => {
    const cues = recording();
    const segments = topicSegments(cues);
    expect(sentenceRanges(cues.slice(0, 3))).toEqual([[0, 0], [1, 1], [2, 2]]);
    const candidates = generateCandidates(cues, segments, { reactions: [601] }, { band: BAND, durationSec: 1800 });
    expect(candidates.length).toBeGreaterThan(20);
    expect(candidates.length).toBeLessThanOrEqual(400);
    for (const c of candidates) {
      expect(c.endSec - c.startSec).toBeGreaterThanOrEqual(BAND.minSec - 0.5);
      expect(c.endSec - c.startSec).toBeLessThanOrEqual(BAND.maxSec);
    }
    const reaction = candidates.find((c) => c.source.includes('REACTION'));
    expect(reaction).toBeDefined();
    expect(reaction!.startSec).toBeLessThan(601);
    expect(reaction!.signals.reactions).toBe(1);
    const longer = generateCandidates(recording(60), topicSegments(recording(60)), {}, { band: BAND, durationSec: 3600 });
    expect(longer.length).toBeGreaterThan(candidates.length);
  });

  it('keeps the shortlist diverse: no time overlaps and at most two per topic', () => {
    const items = [
      { startSec: 0, endSec: 20, segment: 0, text: 'pasta sauce tomatoes garlic' },
      { startSec: 10, endSec: 30, segment: 0, text: 'pasta sauce tomatoes basil' },
      { startSec: 40, endSec: 60, segment: 0, text: 'pasta sauce tomatoes garlic again' },
      { startSec: 70, endSec: 90, segment: 0, text: 'grandmother cooked sunday dinner' },
      { startSec: 900, endSec: 920, segment: 1, text: 'striker scored late goal match' },
    ];
    const picked = mmrSelect(items, [0.9, 0.85, 0.8, 0.5, 0.4], 4);
    // 10-30 overlaps the first pick; 40-60 is the third from topic 0 (cap 2) and says the same thing anyway.
    expect(picked.map((p) => p.startSec)).toEqual([0, 70, 900]);
    const vectors = tfidfVectors(['goal match', 'goal match', 'sauce']);
    expect(cosineSimilarity(vectors[0]!, vectors[1]!)).toBeCloseTo(1, 6);
    expect(cosineSimilarity(vectors[0]!, vectors[2]!)).toBe(0);
  });
});

describe('Judge prompts and parsing', () => {
  it('weighs the rubric and caps a strong opening without a payoff', () => {
    expect(qualityScore({ hook: 80, entertainment: 80, story: 80, shareability: 80, reaction: 80, context: 80 })).toBe(80);
    expect(qualityScore({ hook: 95, entertainment: 90, story: 20, shareability: 90, reaction: 90, context: 90 })).toBe(50);
    expect(qualityScore({})).toBe(0);
  });

  it('shuffles rubric order per call and accepts only ids it sent', () => {
    const a = buildShortlistMessages([{ id: 1, text: 'x' }], 1)[0]!.content;
    const b = buildShortlistMessages([{ id: 1, text: 'x' }], 7)[0]!.content;
    expect(a).not.toBe(b);
    const parsed = parseShortlist('{"scores":[{"id":1,"hook":120,"story":40},{"id":99,"hook":90}]}', [1, 2]);
    expect([...parsed]).toEqual([[1, { hook: 100, story: 40 }]]);
    expect(parseShortlist('not json', [1]).size).toBe(0);
  });

  it('rejects deep evaluations outside the lines sent and reads the verdict', () => {
    expect(parseDeepEval('{"first_line":2,"last_line":50}', 0, 40)).toBeNull();
    expect(parseDeepEval('{"first_line":5,"last_line":9,"standalone":false,"scores":{"story":70},"evidence":{"story":"the payoff"},"category":"funny"}', 0, 40))
      .toMatchObject({ firstLine: 5, lastLine: 9, standalone: false, scores: { story: 70 }, evidence: { story: 'the payoff' }, category: 'FUNNY' });
    expect(parsePair('{"winner":"b"}')).toBe('B');
    expect(parsePair('{"winner":"maybe"}')).toBe('TIE');
  });

  it('asks every pair in both orders and only counts wins that survive the swap', async () => {
    // "long" texts win; but the judge also always prefers whatever comes first when both are short.
    const compare = async (a: string, b: string) => (a.length !== b.length ? (a.length > b.length ? 'A' : 'B') : 'A') as 'A' | 'B';
    const result = await roundRobin(['aaaa', 'bb', 'cc'], compare);
    expect(result.order[0]).toBe(0);
    expect(result.points).toEqual([2, 0.5, 0.5]);
    expect(result.consistency).toBeCloseTo(2 / 3, 3);
  });

  it('reads model settings from the environment', () => {
    expect(getJudgeConfig({})).toBeNull();
    expect(getJudgeConfig({ HIGHLIGHT_LLM_URL: 'https://llm.example/v1', HIGHLIGHT_LLM_API_KEY: 'k', HIGHLIGHT_LLM_MODEL: 'm', DISCOVERY_JUDGE_MODEL: 'big' }))
      .toEqual({ baseUrl: 'https://llm.example/v1', apiKey: 'k', fastModel: 'm', judgeModel: 'big' });
    expect(() => getJudgeConfig({ DISCOVERY_LLM_URL: 'http://llm.example', DISCOVERY_LLM_API_KEY: 'k', DISCOVERY_FAST_MODEL: 'm' })).toThrow('HTTPS');
  });
});

describe('Discovery cascade', () => {
  const base = { durationSec: 1800, pauses: [], band: BAND, score: () => 50, maxResults: 5 };

  it('without a model, ranks the diverse shortlist by the cheap prior', async () => {
    const { highlights, cost } = await discoverHighlights({ ...base, cues: recording(), markers: { reactions: [601] }, tier: 'PRO', judge: null });
    expect(highlights.length).toBe(5);
    expect(cost).toMatchObject({ evaluated: 0, tournament: 0, models: [], usd: 0 });
    expect(cost.candidates).toBeGreaterThan(cost.shortlisted);
    for (let i = 1; i < highlights.length; i++) expect(highlights[i - 1]!.rank).toBeGreaterThanOrEqual(highlights[i]!.rank);
    expect(highlights.every((h) => h.cues.length > 0 && h.cues[0]!.startSec >= -0.01)).toBe(true);
  });

  it('uses the judge to score, move edges, check standalone and run the tournament', async () => {
    const cues = recording();
    const calls: string[] = [];
    const chat: ChatFn = async (model, messages) => {
      const system = messages[0]!.content;
      calls.push(`${model}:${system.slice(0, 20)}`);
      if (system.startsWith('You judge candidate')) {
        const ids = [...messages[1]!.content.matchAll(/#(\d+):/g)].map((m) => Number(m[1]));
        return JSON.stringify({ scores: ids.map((id) => ({ id, hook: 60, entertainment: 60, story: 60, shareability: 60, reaction: 10, context: 70 })) });
      }
      if (system.startsWith('You are an expert')) {
        const marked = [...messages[1]!.content.matchAll(/^\*L(\d+)/gm)].map((m) => Number(m[1]));
        // Reach back two lines for the setup; the football moments are the funny ones.
        const football = /goal|penalty|referee/.test(messages[1]!.content.split('\n').filter((l) => l.startsWith('*')).join(' '));
        return JSON.stringify({ first_line: marked[0]! - 2, last_line: marked.at(-1), standalone: football, scores: { hook: football ? 90 : 50, story: football ? 85 : 50, context: 80 },
          evidence: { hook: 'the striker' }, title: 'A late goal', category: 'FUNNY' });
      }
      return JSON.stringify({ winner: 'A' });
    };
    const { highlights, cost } = await discoverHighlights({ ...base, cues, markers: {}, tier: 'STARTER', judge: { baseUrl: 'https://x', apiKey: 'k', fastModel: 'fast', judgeModel: 'judge' }, chat });
    expect(cost.evaluated).toBeGreaterThan(0);
    expect(cost.tournament).toBeGreaterThan(1);
    expect(cost.consistency).not.toBeNull();
    expect(calls.some((c) => c.startsWith('fast:You judge'))).toBe(true);
    expect(calls.some((c) => c.startsWith('judge:Two candidate'))).toBe(true);
    // The best moment is a football one the judge said stands alone, with its evidence as the hook reason.
    expect(highlights[0]!.transcript).toMatch(/goal|penalty|referee|striker|goalkeeper|stadium|coach/);
    expect(highlights[0]).toMatchObject({ category: 'FUNNY', title: 'A late goal', reasons: { hook: '“the striker”', flow: 'Makes sense on its own.' } });
    expect(highlights[0]!.scores).toMatchObject({ hook: 90, story: 85 });
  });

  it('skips the tournament on the free tier and never returns moments the compliance gate rejects', async () => {
    const chat: ChatFn = async () => '{}';
    const free = await discoverHighlights({ ...base, cues: recording(), markers: {}, tier: 'FREE', judge: { baseUrl: 'https://x', apiKey: 'k', fastModel: 'f', judgeModel: 'j' }, chat });
    expect(free.cost.tournament).toBe(0);
    const none = await discoverHighlights({ ...base, cues: recording(), markers: {}, tier: 'PRO', judge: null, score: (t) => (/sauce|goal|tomatoes|striker/i.test(t) ? 0 : 50) });
    expect(none.highlights.every((h) => !/sauce|goal|tomatoes|striker/i.test(h.transcript))).toBe(true);
  });

  it('reads the switch, the tier, prices and sums costs', () => {
    expect(cascadeEnabled({})).toBe(false);
    expect(cascadeEnabled({ DISCOVERY_CASCADE: 'on' })).toBe(true);
    expect(discoveryTierFor('PRO')).toBe('PRO');
    expect(discoveryTierFor('LEGACY')).toBe('FREE');
    const prices = modelPrices({ DISCOVERY_MODEL_PRICES: '{"fast":{"input":0.25,"output":1.5},"bad":{"input":"x"}}' });
    expect(prices).toEqual({ fast: { input: 0.25, output: 1.5 } });
    expect(usdFor([{ model: 'fast', inputTokens: 1_000_000, outputTokens: 100_000, calls: 3 }], prices)).toBe(0.4);
    expect(usdFor([{ model: 'unpriced', inputTokens: 5, outputTokens: 5, calls: 1 }], prices)).toBeNull();
    const summary = summarizeAnalysisCosts([
      JSON.stringify({ recordingSec: 7200, wallSec: 360, llmInputTokens: 1000, llmOutputTokens: 100, rankedBy: 'CASCADE', discovery: { usd: 0.5 } }),
      JSON.stringify({ recordingSec: 3600, wallSec: 120, rankedBy: 'RULES' }), 'not json', '{}',
    ]);
    expect(summary).toMatchObject({ analyses: 2, recordingHours: 3, wallSecPerRecordingHour: 160, discoveryUsd: 0.5, pricedAnalyses: 1, rankedBy: { CASCADE: 1, RULES: 1 } });
  });
});

describe('Live chat signal', () => {
  afterEach(() => { delete process.env['CHAT_INGEST_SECRET']; });

  it('buckets messages and finds bursts against the channel baseline', () => {
    const start = Date.UTC(2026, 11, 1, 20);
    expect(bucketMessages([new Date(start + 1000), new Date(start + 9000), new Date(start + 12_000)]))
      .toEqual([{ bucketStart: new Date(start), messages: 2 }, { bucketStart: new Date(start + 10_000), messages: 1 }]);
    const buckets = Array.from({ length: 60 }, (_, i) => ({ bucketStart: new Date(start + i * 10_000), messages: i === 30 ? 60 : i === 32 ? 55 : i === 45 ? 50 : 5 + (i % 3) }));
    // Bursts 20 s apart are one moment (the first counts, at its bucket middle); one 150 s later is another.
    expect(chatBursts(buckets, buckets.map((b) => b.messages), start)).toEqual([305, 455]);
  });

  it('accepts counts only with the connector secret and adds them up', async () => {
    const stored: unknown[] = [];
    const prisma = { chatActivity: { upsert: async (args: unknown) => { stored.push(args); return {}; } } } as unknown as PrismaClient;
    const app = Fastify();
    registerChatActivityRoutes(app, prisma);
    const post = (headers: Record<string, string>, payload: unknown) => app.inject({ method: 'POST', url: '/api/v1/integrations/chat-activity', headers, payload: payload as object });
    expect((await post({}, {})).statusCode).toBe(401);
    process.env['CHAT_INGEST_SECRET'] = 's3cret';
    expect((await post({ 'x-chat-ingest-secret': 'wrong' }, {})).statusCode).toBe(401);
    expect((await post({ 'x-chat-ingest-secret': 's3cret' }, { platform: 'TWITCH', channel: 'bad name!', buckets: [] })).statusCode).toBe(400);
    const ok = await post({ 'x-chat-ingest-secret': 's3cret' }, { platform: 'twitch', channel: 'SomeStreamer', buckets: [{ at: '2026-12-01T20:00:07Z', messages: 12 }] });
    expect(ok.json()).toEqual({ success: true, data: { stored: 1 } });
    expect(stored[0]).toMatchObject({
      where: { platform_channel_bucketStart: { platform: 'TWITCH', channel: 'somestreamer', bucketStart: new Date('2026-12-01T20:00:00Z') } },
      update: { messages: { increment: 12 } },
    });
    await app.close();
  });
});

describe('Platform limits', () => {
  it('takes Shorts and Reels up to three minutes and nothing longer', () => {
    expect(validatePostForPlatform({ platform: 'YOUTUBE_SHORTS', durationSec: 120, captionText: 'x' }).valid).toBe(true);
    expect(validatePostForPlatform({ platform: 'INSTAGRAM_REELS', durationSec: 170, captionText: 'x' }).valid).toBe(true);
    expect(validatePostForPlatform({ platform: 'YOUTUBE_SHORTS', durationSec: 200, captionText: 'x' }).valid).toBe(false);
    expect(validatePostForPlatform({ platform: 'FACEBOOK_REELS', durationSec: 120, captionText: 'x' }).valid).toBe(false);
  });
});
