import { describe, expect, it } from 'vitest';
import { ClipCutSchema } from '@clip-network/shared';
import {
  addCut, cutRangeFor, exportCaptions, flatWords, isCut, keptSeconds, linesAsCaptions, removeCut, shiftCuts, withWordsHidden, withWordText, type EditCue,
} from './transcript-edits';

const captions: EditCue[] = [
  { startSec: 0.5, endSec: 2, text: 'keep this part', words: [
    { startSec: 0.5, endSec: 1, text: 'keep' }, { startSec: 1, endSec: 1.5, text: 'this' }, { startSec: 1.5, endSec: 2, text: 'part' }] },
  { startSec: 3, endSec: 4, text: 'cut me', words: [{ startSec: 3, endSec: 3.4, text: 'cut' }, { startSec: 3.4, endSec: 4, text: 'me' }] },
  { startSec: 6, endSec: 7, text: 'no word timings' },
];

describe('Transcript edits', () => {
  const words = flatWords(captions);

  it('lists words in reading order; a caption without word timings counts as one word', () => {
    expect(words.map((w) => w.text)).toEqual(['keep', 'this', 'part', 'cut', 'me', 'no word timings']);
    expect(words[5]).toMatchObject({ cue: 2, word: null });
  });

  it('cuts from halfway into the pause before to halfway into the pause after, or to the clip edges', () => {
    // Pause 2.0-3.0 before "cut" and 4.0-6.0 after "me", each reached at most 0.4 s from the words: 2.6 to 4.4.
    expect(cutRangeFor(words, 3, 4, 10)).toEqual({ startSec: 2.6, endSec: 4.4 });
    expect(cutRangeFor(words, 0, 0, 10)).toEqual({ startSec: 0, endSec: 1 });
    expect(cutRangeFor(words, 5, 5, 10)).toEqual({ startSec: 5.6, endSec: 10 });
  });

  it('merges cuts that touch and restores part of one', () => {
    const cuts = addCut(addCut([], { startSec: 2.5, endSec: 4.2 }), { startSec: 4.2, endSec: 5 });
    expect(cuts).toEqual([{ startSec: 2.5, endSec: 5 }]);
    expect(removeCut(cuts, { startSec: 3, endSec: 3.4 })).toEqual([{ startSec: 2.5, endSec: 3 }, { startSec: 3.4, endSec: 5 }]);
    expect(isCut(cuts, words[3]!)).toBe(true);
    expect(isCut(cuts, words[2]!)).toBe(false);
  });

  it('keeps only the start and end of a timeline segment, which the API schema requires', () => {
    const segment = { startSec: 4, endSec: 6, cut: false };
    expect(addCut([], segment)).toEqual([{ startSec: 4, endSec: 6 }]);
    expect(ClipCutSchema.safeParse(addCut([], segment)[0]).success).toBe(true);
  });

  it('counts the seconds left after cuts', () => {
    expect(keptSeconds([{ startSec: 0, endSec: 2 }, { startSec: 8, endSec: 12 }], 10)).toBe(6);
    expect(keptSeconds([{ startSec: 0, endSec: 18.37 }], 18.37)).toBe(0);
  });

  it('fixes a word and hides words from the captions, never touching the timings', () => {
    const fixed = withWordText(captions, words[1]!, '  that ');
    expect(fixed[0]!.text).toBe('keep that part');
    expect(fixed[0]!.words![1]).toEqual({ startSec: 1, endSec: 1.5, text: 'that' });
    const hidden = withWordsHidden(fixed, [flatWords(fixed)[3]!, flatWords(fixed)[4]!]);
    expect(flatWords(hidden).filter((w) => w.hidden).map((w) => w.text)).toEqual(['cut', 'me']);
    // Hiding words that are all hidden shows them again.
    expect(flatWords(withWordsHidden(hidden, flatWords(hidden).slice(3, 5))).some((w) => w.hidden)).toBe(false);
  });

  it('exports captions without hidden words or emptied captions, with only the fields the API takes', () => {
    const hidden = withWordsHidden(captions, words.slice(3, 5));
    expect(exportCaptions(hidden)).toEqual([
      { startSec: 0.5, endSec: 2, text: 'keep this part', words: captions[0]!.words },
      { startSec: 6, endSec: 7, text: 'no word timings' },
    ]);
  });

  it('moves cuts onto a new start and keeps them inside the new length', () => {
    // The clip now starts 5 s earlier: cuts move 5 s later; one that falls past the new end is trimmed.
    expect(shiftCuts([{ startSec: 2, endSec: 3 }, { startSec: 18, endSec: 22 }], 5, 25)).toEqual([{ startSec: 7, endSec: 8 }, { startSec: 23, endSec: 25 }]);
    expect(shiftCuts([{ startSec: 2, endSec: 3 }], -4, 20)).toEqual([]);
  });

  it('turns recording lines into captions of the clip', () => {
    const lines = [{ startSec: 98, endSec: 101, text: 'before and in' }, { startSec: 104, endSec: 106, text: 'inside' }, { startSec: 130, endSec: 131, text: 'after' }];
    expect(linesAsCaptions(lines, { startSec: 100, endSec: 120 })).toEqual([
      { startSec: 0, endSec: 1, text: 'before and in' }, { startSec: 4, endSec: 6, text: 'inside' },
    ]);
  });
});
