import { describe, expect, it } from 'vitest';
import { MIN_VIRAL_COVERAGE, scoreViralPotential, VIRAL_WEIGHTS, viralTier, type EditCheck } from '@clip-network/clip-engine';

const checks: EditCheck[] = [
  { id: 'HOOK', ok: true, detail: '', value: 0.1, atSec: 0 },
  { id: 'FRAMING', ok: true, detail: '', value: 0 },
  { id: 'VISUAL_CHANGE', ok: true, detail: '', value: 3, atSec: 4 },
  { id: 'ENDING', ok: true, detail: '', value: 1, atSec: 29 },
  { id: 'CAPTION_PACE', ok: true, detail: '', value: 4 },
];
const moment = { hook: 80, story: 70, context: 90, emotion: 60, reaction: 85, shareability: 75 };
const base = { durationSec: 30, moment, checks, wordCount: 90 };

describe('scoreViralPotential', () => {
  it('weights add up to 100', () => {
    expect(Object.values(VIRAL_WEIGHTS).reduce((sum, weight) => sum + weight, 0)).toBe(100);
  });

  it('reports retention and sound as missing before publishing, and scores over the rest only', () => {
    const score = scoreViralPotential(base);
    const byId = Object.fromEntries(score.factors.map((factor) => [factor.id, factor]));
    for (const id of ['RETENTION', 'SOUND'] as const) {
      expect(byId[id]).toMatchObject({ score: null, source: 'MISSING' });
    }
    // Replay: 0.1 s before the first word plus 1 s after the last is 1.1 s of quiet at the loop point.
    expect(byId.REPLAY).toMatchObject({ score: 83, source: 'ESTIMATED' });
    expect(score.coverage).toBe(75);
    expect(score.confidence).toBe('MEDIUM');
    // Hook: 0.6 x 80 + 0.4 x 100; story is the mean of story and context; emotion the larger of emotion and reaction.
    expect(byId.HOOK).toMatchObject({ score: 88, source: 'MEASURED' });
    expect(byId.STORY).toMatchObject({ score: 80, source: 'ESTIMATED' });
    expect(byId.EMOTION).toMatchObject({ score: 85, source: 'ESTIMATED' });
    const present = score.factors.filter((factor) => factor.score !== null);
    const expected = Math.round(present.reduce((sum, factor) => sum + factor.weight * factor.score!, 0) / 75);
    expect(score.total).toBe(expected);
    expect(score.tier).toBe(viralTier(expected));
    expect(score.weaknesses).toEqual([]);
  });

  it('never fills a missing measurement: no checks and no moment gives no total', () => {
    const score = scoreViralPotential({ durationSec: 30, moment: null, checks: null, wordCount: null });
    expect(score.coverage).toBeLessThan(MIN_VIRAL_COVERAGE);
    expect(score.total).toBeNull();
    expect(score.tier).toBeNull();
    expect(score.confidence).toBe('LOW');
    expect(score.factors.every((factor) => factor.score === null && factor.source === 'MISSING')).toBe(true);
  });

  it('ignores checks stored before their measurements were kept', () => {
    const old = checks.map(({ value: _value, atSec: _atSec, ...check }) => check);
    const score = scoreViralPotential({ ...base, checks: old });
    expect(score.factors.find((factor) => factor.id === 'VISUAL')).toMatchObject({ score: null, source: 'MISSING' });
    expect(score.factors.find((factor) => factor.id === 'HOOK')).toMatchObject({ score: 80, source: 'ESTIMATED' });
  });

  it('lists timed weaknesses: a late first word, a long still shot, a long tail and a wide picture', () => {
    const weak: EditCheck[] = [
      { id: 'HOOK', ok: false, detail: '', value: 2.5, atSec: 0 },
      { id: 'FRAMING', ok: false, detail: '', value: 27.2 },
      { id: 'VISUAL_CHANGE', ok: false, detail: '', value: 17.6, atSec: 9.1 },
      { id: 'ENDING', ok: false, detail: '', value: 5, atSec: 43.9 },
      { id: 'CAPTION_PACE', ok: true, detail: '', value: 6 },
    ];
    const score = scoreViralPotential({ ...base, durationSec: 48.9, checks: weak });
    expect(score.weaknesses[0]).toMatchObject({ factor: 'HOOK', atSec: 0 });
    expect(score.weaknesses).toEqual(expect.arrayContaining([
      expect.objectContaining({ factor: 'VISUAL', atSec: 9.1 }),
      expect.objectContaining({ factor: 'PAYOFF', atSec: 43.9 }),
      expect.objectContaining({ factor: 'VISUAL', detail: expect.stringContaining('56% of the clip') }),
    ]));
  });

  it('uses published viewing data for retention when the platform reported it', () => {
    const score = scoreViralPotential({ ...base, published: { avgViewPct: 70, hookHoldPct: null } });
    expect(score.factors.find((factor) => factor.id === 'RETENTION')).toMatchObject({ score: 70, source: 'MEASURED' });
    expect(score.coverage).toBe(95);
    expect(score.confidence).toBe('HIGH');
  });
});

describe('scoreViralPotential coverage floor', () => {
  it('gives no total for a clip without the moment analysis (edit measurements alone are under half the weight)', () => {
    const score = scoreViralPotential({ ...base, moment: null });
    expect(score.coverage).toBe(43);
    expect(score.total).toBeNull();
    expect(score.confidence).toBe('LOW');
  });
});
