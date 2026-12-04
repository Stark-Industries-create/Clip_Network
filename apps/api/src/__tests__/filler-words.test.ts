import { describe, expect, it } from 'vitest';
import { fillerRanges, isFillerWord, withoutFillers, type TimedSpeechCue } from '@clip-network/clip-engine';

const cue: TimedSpeechCue = {
  startSec: 0, endSec: 3, text: 'Um, so we, uh, won the game',
  words: [
    { startSec: 0, endSec: 0.3, text: 'Um,' }, { startSec: 0.5, endSec: 0.7, text: 'so' }, { startSec: 0.7, endSec: 0.9, text: 'we,' },
    { startSec: 1.0, endSec: 1.3, text: 'uh,' }, { startSec: 1.4, endSec: 1.7, text: 'won' }, { startSec: 1.7, endSec: 1.9, text: 'the' },
    { startSec: 1.9, endSec: 2.4, text: 'game' },
  ],
};

describe('filler words', () => {
  it('knows hesitation sounds from real words', () => {
    expect(['um', 'Uh,', 'erm', 'hmm', 'Ahh'].every(isFillerWord)).toBe(true);
    expect(['so', 'like', 'umbrella', 'her', 'a'].some(isFillerWord)).toBe(false);
  });

  it('cuts each filler and the short gap after it', () => {
    expect(fillerRanges([cue])).toEqual([{ startSec: 0, endSec: 0.5 }, { startSec: 0.98, endSec: 1.4 }]);
  });

  it('takes fillers out of the captions and keeps the sentence capitalised', () => {
    const [clean] = withoutFillers([cue]);
    expect(clean!.text).toBe('So we, won the game');
    expect(clean!.words!.map((word) => word.text)).toEqual(['so', 'we,', 'won', 'the', 'game']);
    expect(withoutFillers([{ startSec: 0, endSec: 1, text: 'Hmm.' }])).toEqual([]);
  });
});
