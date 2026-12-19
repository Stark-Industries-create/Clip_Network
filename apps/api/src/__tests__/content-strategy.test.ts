import { describe, expect, it } from 'vitest';
import { parseAsk, resolveStrategy, strategyFit, strategyScore } from '../engines/discovery/strategy.js';
import { pickForStrategy, steersPicking, transcriptLoops } from '../engines/editing/source-automation.js';
import { AUTO_CLIP_LENGTHS } from '@clip-network/shared';

describe('Reading a creator ask', () => {
  it('understands the kinds of asks creators write', () => {
    expect(parseAsk('Find the ten funniest moments.')).toMatchObject({ mode: 'FUNNY', count: 10 });
    expect(parseAsk('Extract every discussion about artificial intelligence.'))
      .toMatchObject({ mode: 'TOPICS', topics: ['artificial intelligence'] });
    expect(parseAsk('Find the most valuable business advice')).toMatchObject({ mode: 'TEACHING' });
    expect(parseAsk('Create cinematic storytelling edits')).toMatchObject({ mode: 'STORIES' });
    expect(parseAsk('Clips about AI and money')).toMatchObject({ mode: 'TOPICS', topics: ['ai', 'money'] });
  });

  it('keeps anything it does not understand as best moments, with the words', () => {
    expect(parseAsk('Generate clips suitable for TikTok')).toEqual({ mode: 'BEST', ask: 'Generate clips suitable for TikTok' });
  });

  it('does not read a series length or a duration as a clip count', () => {
    expect(parseAsk('Create a 15-part educational series').count).toBeUndefined();
    expect(parseAsk('Make 60 second clips about AI').count).toBeUndefined();
  });
});

describe('Speech-to-text loops', () => {
  it('finds a word or phrase stuck on repeat, as heard in a Hinglish podcast', () => {
    expect(transcriptLoops('always demonstrate what you are saying. very very very very very very very')).toBe(true);
    expect(transcriptLoops('That is what you are requiring. Pura Pura Pura Pura Pura Pura Mee Raju.')).toBe(true);
    expect(transcriptLoops('and you know and you know and you know and you know and you know it')).toBe(true);
  });

  it('leaves ordinary repetition alone', () => {
    expect(transcriptLoops('No, no, no. That was that was that was the moment, very very good.')).toBe(false);
    expect(transcriptLoops('Ha ha ha ha ha ha, no no no no no no, that is the funniest thing.')).toBe(false);
  });
});

describe('Storing what a creator asked for', () => {
  it('lets a picked kind win over the words, and the words fill in the rest', () => {
    expect(resolveStrategy({ mode: 'STORIES', ask: 'ten moments about money' }))
      .toEqual({ mode: 'STORIES', ask: 'ten moments about money', count: 10, topics: ['money'] });
    expect(resolveStrategy({ mode: 'BEST', ask: 'the funniest bits' })).toMatchObject({ mode: 'FUNNY' });
  });

  it('stores nothing when nothing beyond the best moments was asked', () => {
    expect(resolveStrategy({ mode: 'BEST' })).toBeNull();
    expect(resolveStrategy({ ask: '   ' })).toBeNull();
    expect(resolveStrategy(null)).toBeNull();
    expect(steersPicking({ mode: 'BEST' })).toBe(false);
    expect(steersPicking({ mode: 'BEST', count: 5 })).toBe(true);
  });

  it('keeps a count or subjects given as such, and keeps long subjects storable', () => {
    expect(resolveStrategy({ mode: 'FUNNY', count: 5 })).toEqual({ mode: 'FUNNY', count: 5 });
    expect(resolveStrategy({ mode: 'BEST', topics: ['cricket'] })).toEqual({ mode: 'BEST', topics: ['cricket'] });
    const long = parseAsk('clips about artificial intelligence regulation in Europe over the next decade and beyond');
    expect(long.topics!.every((topic) => topic.length <= 60)).toBe(true);
  });
});

describe('Picking moments for an ask', () => {
  // Forty-second blocks of speech, a story, a joke and two lessons, ten minutes of recording in all.
  const lines: [number, string][] = [
    [0, 'Welcome everyone, today we talk about chips and computing and what is next for the industry overall.'],
    [60, 'I remember when I was nineteen, one day my father called me and then everything changed for our family.'],
    [180, 'Haha no way, he was kidding, that is hilarious, I was like bro that is insane, I could not stop laughing.'],
    [300, 'Here is the key. The reason is simple: you should price for value. For example, a framework I use is this.'],
    [420, 'The secret is consistency. You need to show up daily. In other words, the lesson is to build the habit first.'],
  ];
  const cues = lines.flatMap(([at, text]) => text.split(/(?<=[.,]) /).map((part, index) => ({ startSec: at + index * 8, endSec: at + index * 8 + 8, text: part })));
  const manifest = { durationSec: 600, cues, beats: [], peaks: [], scenes: [], pauses: [] } as never;
  const lengths = AUTO_CLIP_LENGTHS;
  const score = () => 50;

  it('keeps the moments that fit and as many as were asked for', () => {
    const picked = pickForStrategy(manifest, [], score, lengths, { mode: 'TEACHING', count: 2 });
    expect(picked).toHaveLength(2);
    expect(picked.every((moment) => strategyFit({ mode: 'TEACHING' }, moment.transcript) > 0)).toBe(true);
    expect(picked[0]!.reason).toMatch(/lessons and advice/);
  });

  it('never keeps two moments that overlap, and keeps them in recording order', () => {
    const picked = pickForStrategy(manifest, [], score, lengths, { mode: 'FUNNY', count: 5 });
    for (let index = 1; index < picked.length; index += 1) expect(picked[index]!.startSec).toBeGreaterThanOrEqual(picked[index - 1]!.endSec);
    expect(picked.length).toBeGreaterThan(0);
    expect(picked.every((moment) => /hilarious|laughing|kidding/.test(moment.transcript))).toBe(true);
  });

  it('keeps the best moments as usual when nothing fits the ask', () => {
    const picked = pickForStrategy(manifest, [], score, lengths, { mode: 'TOPICS', topics: ['cricket'] });
    expect(picked.length).toBeGreaterThan(0);
    expect(picked.every((moment) => !moment.reason)).toBe(true);
  });
});

describe('Fitting moments to a strategy', () => {
  const story = 'I remember when I was nineteen, one day my father called me and then everything changed.';
  const lesson = 'Here is the key. The reason is simple: you should price for value. For example, a framework I use is this.';
  const joke = 'Haha, no way, he was kidding, that is hilarious. I was like, bro, that is insane.';

  it('scores each kind of moment highest for its own mode', () => {
    expect(strategyFit({ mode: 'STORIES' }, story)).toBeGreaterThan(strategyFit({ mode: 'STORIES' }, lesson));
    expect(strategyFit({ mode: 'TEACHING' }, lesson)).toBeGreaterThan(strategyFit({ mode: 'TEACHING' }, joke));
    expect(strategyFit({ mode: 'FUNNY' }, joke)).toBeGreaterThan(strategyFit({ mode: 'FUNNY' }, story));
  });

  it('keeps to the subject asked for, short forms included', () => {
    const ai = { mode: 'TOPICS' as const, topics: ['ai'] };
    expect(strategyFit(ai, 'Nvidia built chips that every artificial intelligence model now runs on.')).toBe(1);
    expect(strategyFit(ai, 'My mother cooked dinner for the whole family.')).toBe(0);
    expect(strategyFit({ mode: 'TOPICS', topics: ['पैसा'] }, 'असली पैसा कहाँ है')).toBe(0.5);
  });

  it('leaves the score alone for best moments, and never drops a moment to nothing', () => {
    expect(strategyScore({ mode: 'BEST' }, 0.7, story)).toBe(0.7);
    expect(strategyScore(null, 0.7, story)).toBe(0.7);
    expect(strategyScore({ mode: 'FUNNY' }, 1, 'Plain words with nothing in them.')).toBeCloseTo(0.2);
  });
});
