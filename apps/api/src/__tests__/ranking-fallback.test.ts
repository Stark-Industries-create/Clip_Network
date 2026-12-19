import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteRankingFallback, picksToHighlights } from '../engines/editing/recording-analysis.js';
import { buildHighlightMessages, LLM_CLIP_LINE_SLACK_SEC, LLM_CLIP_MAX_SEC, LLM_CLIP_MIN_SEC } from '../integrations/llm-highlights.js';

const cue = (startSec: number, endSec: number, text: string) => ({ startSec, endSec, text });

describe('LLM clip length band', () => {
  it('asks the model for the same band the parser keeps', () => {
    const [system] = buildHighlightMessages({ title: 't', transcript: 'L0 [0:00]: hi', slots: 1, requiredTopics: [], bannedKeywords: [] });
    expect(system!.content).toContain(`(${LLM_CLIP_MIN_SEC} to ${LLM_CLIP_MAX_SEC} seconds)`);
  });

  it('drops picks under the asked minimum less the line slack and over the maximum', () => {
    const lines = Array.from({ length: 40 }, (_, i) => cue(i * 2, i * 2 + 2, `This is a complete sentence number ${i} with a real point.`));
    const score = () => 100;
    const pick = (lastLine: number) => picksToHighlights([{ firstLine: 0, lastLine, hookScore: 90, reason: '' }], lines, 600, score);
    expect(12).toBeLessThan(LLM_CLIP_MIN_SEC - LLM_CLIP_LINE_SLACK_SEC);
    expect(pick(5)).toHaveLength(0); // 12 s
    expect(pick(6)).toHaveLength(1); // 14 s, inside the slack
    expect(pick(30)).toHaveLength(0); // 62 s
  });
});

describe('noteRankingFallback', () => {
  afterEach(() => vi.restoreAllMocks());

  it('records each failed ranker on the cost and logs one structured warning each', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cost: Parameters<typeof noteRankingFallback>[0] = {};
    noteRankingFallback(cost, 'CASCADE', new Error('judge timed out'), 'YOUTUBE');
    noteRankingFallback(cost, 'LLM', 'not an error');
    expect(cost.rankingFallbacks).toEqual([{ ranker: 'CASCADE', reason: 'judge timed out' }, { ranker: 'LLM', reason: 'unknown' }]);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(warn.mock.calls[0]![0]))).toMatchObject({ level: 'warn', event: 'RANKING_FALLBACK', ranker: 'CASCADE', next: 'LLM_OR_RULES', platform: 'YOUTUBE' });
    expect(JSON.parse(String(warn.mock.calls[1]![0]))).toMatchObject({ ranker: 'LLM', next: 'RULES' });
  });

  it('cuts long reasons to 200 characters', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cost: Parameters<typeof noteRankingFallback>[0] = {};
    noteRankingFallback(cost, 'LLM', new Error('x'.repeat(500)));
    expect(cost.rankingFallbacks![0]!.reason).toHaveLength(200);
  });
});
