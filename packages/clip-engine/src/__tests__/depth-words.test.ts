import { describe, expect, it } from 'vitest';
import { chooseDepthWords } from '../depth-words.js';
import { segmentsUntil } from '../stream-pipeline.js';
import type { TimedSpeechCue } from '../caption-engine.js';

/** One cue per sentence, half a second per word. */
function speech(text: string, startSec = 0): TimedSpeechCue[] {
  let at = startSec;
  return text.split(/(?<=[.!?])\s+/).map((sentence) => {
    const words = sentence.split(' ').map((word) => ({ text: word, startSec: at, endSec: (at += 0.5) - 0.05 }));
    return { startSec: words[0]!.startSec, endSec: words.at(-1)!.endSec, text: sentence, words };
  });
}

describe('chooseDepthWords', () => {
  it('stands only words that were said, in capitals, without filler or punctuation', () => {
    const cues = speech('And then we lost everything. It was a brutal winter. They made about $50,000 again.');
    const words = chooseDepthWords(cues, 12).map((moment) => moment.word);
    expect(words).toContain('$50,000');
    expect(words.length).toBeGreaterThan(0);
    const said = cues.flatMap((cue) => cue.text.toUpperCase().replace(/[.]/g, '').split(' '));
    for (const word of words) expect(said).toContain(word);
    expect(words).not.toContain('ABOUT');
    expect(words).not.toContain('EVERYTHING');
  });

  it('keeps words apart, on the frame grid and inside the clip', () => {
    const cues = speech('Discipline beats talent. Practice beats genius. Patience beats panic. Courage beats comfort. Silence beats shouting.');
    const moments = chooseDepthWords(cues, 7.5);
    const times = moments.map((moment) => moment.atSec).sort((a, b) => a - b);
    times.slice(1).forEach((at, i) => expect(at - times[i]!).toBeGreaterThanOrEqual(4.5));
    for (const { atSec, durationSec } of moments) {
      expect(Math.abs(atSec * 30 - Math.round(atSec * 30))).toBeLessThan(1e-6);
      expect(atSec + durationSec).toBeLessThanOrEqual(7.5);
      expect(durationSec).toBeGreaterThanOrEqual(1.1);
    }
  });

  it('never stands a word across a cut, over other graphics or outside the close-ups', () => {
    const cues = speech('We finally found courage in the middle of nowhere today.');
    const across = chooseDepthWords(cues, 8, { cuts: [2, 4] });
    for (const { atSec, durationSec } of across) {
      for (const cut of [2, 4]) expect(atSec < cut && atSec + durationSec > cut).toBe(false);
    }
    expect(across.length).toBeGreaterThan(0);
    expect(chooseDepthWords(cues, 8, { avoid: [{ startSec: 0, endSec: 8 }] })).toEqual([]);
    expect(chooseDepthWords(cues, 8, { within: [] })).toEqual([]);
    expect(chooseDepthWords(cues, 8, { cuts: [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5] }).every((m) => m.atSec > 4.4)).toBe(true);
  });

  it('prefers the peak and leaves masked swearing alone', () => {
    const cues = speech('Some people prefer mountains. It was total f**king madness.', 4);
    expect(chooseDepthWords(cues, 12, { peak: { startSec: 6, endSec: 9 } })[0]!.word).toBe('MADNESS');
    expect(chooseDepthWords(speech('What the f**k!', 1), 6)).toEqual([]);
  });

  it('never stands a filler word there unless the creator named it', () => {
    const cues = speech('It is kind of like what happens.');
    expect(chooseDepthWords(cues, 8)).toEqual([]);
    expect(chooseDepthWords(cues, 8, { keywords: ['kind'] })[0]!.word).toBe('KIND');
  });

  it('stands a word in any script', () => {
    expect(chooseDepthWords(speech('यह हिम्मत है।'), 6)[0]!.word).toBe('हिम्मत');
  });
});

describe('segmentsUntil', () => {
  it('drops the parts after the moment and shortens the one it ends in', () => {
    const parts = [{ startSec: 0, endSec: 5 }, { startSec: 6, endSec: 10 }, { startSec: 12, endSec: 20 }];
    expect(segmentsUntil(parts, 6, 0)).toEqual([{ startSec: 0, endSec: 5 }, { startSec: 6, endSec: 7 }]);
    expect(segmentsUntil(parts, 100, 0)).toEqual(parts);
  });
});
