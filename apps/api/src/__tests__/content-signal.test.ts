import { describe, expect, it } from 'vitest';
import { clipLengthsForRange } from '@clip-network/shared';
import { CONTENT_SPARK_MAX, contentSignalEnabled, contentSpark, sharedScore } from '../engines/editing/content-signal.js';
import { selectHighlight } from '../engines/editing/source-automation.js';

const line = (startSec: number, endSec: number, text: string) => ({ startSec, endSec, text });

describe('contentSpark', () => {
  it('scores laughter, surprise, a story and stakes', () => {
    expect(contentSpark('And that was it. [laughter]')).toBe(4);
    expect(contentSpark('Hahaha he really did that')).toBe(4);
    expect(contentSpark('jajaja no puede ser')).toBe(4);
    expect(contentSpark('No way, are you serious?')).toBe(3);
    expect(contentSpark('So I was standing there and turns out he owned the place')).toBe(3);
    expect(contentSpark('We lost $40,000 on it')).toBe(2);
    expect(contentSpark('it cost 3 million')).toBe(2);
  });

  it('gives nothing to plain explanation or to look-alike words', () => {
    expect(contentSpark('The settings page lets you choose a default export format.')).toBe(0);
    expect(contentSpark('')).toBe(0);
    expect(contentSpark('Chad said the halo was fine')).toBe(0);
    expect(contentSpark('we tested 3 kinds of keyboards')).toBe(0);
  });

  it('is capped', () => {
    expect(contentSpark('[laughter] no way, true story, I lost $500 one time, insane')).toBe(CONTENT_SPARK_MAX);
  });
});

describe('sharedScore', () => {
  it('is the same base for every text unless switched on', () => {
    expect(contentSignalEnabled({} as NodeJS.ProcessEnv)).toBe(false);
    expect(contentSignalEnabled({ RULES_CONTENT_SIGNAL: 'on' } as NodeJS.ProcessEnv)).toBe(true);
    expect(sharedScore(50, false)('hahaha no way')).toBe(50);
    expect(sharedScore(50, true)('hahaha no way')).toBe(57);
    expect(sharedScore(50, true)('A calm sentence.')).toBe(50);
  });

  it('lets the rules ranker prefer the funnier of two otherwise equal moments', () => {
    const plain = 'We set up the camera by the window before the session started that morning and checked every cable twice.';
    const funny = 'We set up the camera by the window and then the whole tripod fell over, no way, everyone burst out laughing hahaha.';
    const cues = [
      line(100, 106, 'First we talked about the plan for the day with the whole crew.'),
      line(106, 128, plain),
      line(135, 141, 'Then we talked about the plan for the night with the whole crew.'),
      line(141, 163, funny),
    ];
    const lengths = clipLengthsForRange(20, 40);
    const flat = selectHighlight(cues, sharedScore(50, false), [], 600, lengths);
    const sparked = selectHighlight(cues, sharedScore(50, true), [], 600, lengths);
    expect(flat?.startSec).toBe(100);
    expect(sparked?.startSec).toBe(135);
  });
});
