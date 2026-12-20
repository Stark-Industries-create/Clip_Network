import { describe, expect, it } from 'vitest';
import type { TimedSpeechCue } from '@clip-network/clip-engine';
import { agreement, alignWords, timeCaptionWords, withoutRepeatedLines } from '../engines/editing/caption-alignment.js';

/** A recognizer line with one word every `step` seconds from `at`. */
function heardLine(text: string, at: number, step = 0.4): TimedSpeechCue {
  const words = text.split(' ').map((word, i) => ({ text: word, startSec: at + i * step, endSec: at + i * step + step * 0.9 }));
  return { startSec: words[0]!.startSec, endSec: words.at(-1)!.endSec, text, words };
}

describe('Caption words timed by the recognizer', () => {
  it('lines up equal words and substitutions, and skips extra words on either side', () => {
    expect(alignWords(["I'm", 'here', 'in', 'a', 'hospital'], ['When', 'here', 'in', 'a', 'hospital'])).toEqual([0, 1, 2, 3, 4]);
    expect(alignWords(['we', 'got', 'it'], ['um', 'we', 'got', 'it'])).toEqual([1, 2, 3]);
    expect(alignWords(['so', 'we', 'really', 'got', 'it'], ['we', 'got', 'it'])).toEqual([-1, 0, -1, 1, 2]);
  });

  it('keeps the caption words where the recognizer misheard a short opening ("When here" for "I\'m here")', () => {
    const captions: TimedSpeechCue[] = [{ startSec: 125, endSec: 129, text: "I'm here in a hospital. I want to know, why are wishes important?" }];
    const heard = [heardLine('When here in a hospital. I want to know why are wishes important?', 125.3)];
    const timed = timeCaptionWords(captions, heard, 120, 140)!;
    expect(timed).not.toBeNull();
    expect(timed[0]!.text).toBe(captions[0]!.text);
    expect(timed[0]!.words!.map((word) => word.text)[0]).toBe("I'm");
    // The opening word takes the time the recognizer heard it at, not the caption's rough line start.
    expect(timed[0]!.words![0]!.startSec).toBeCloseTo(125.3);
    expect(timed[0]!.startSec).toBeCloseTo(125.3);
  });

  it('places a caption word the recognizer missed between its timed neighbours, never backwards', () => {
    const captions: TimedSpeechCue[] = [{ startSec: 10, endSec: 13, text: 'Brooke got to cook with Christina Tosi' }];
    const heard = [heardLine('Brooke got to cook with Tozi', 10)];
    const words = timeCaptionWords(captions, heard, 0, 20)![0]!.words!;
    expect(words.map((word) => word.text)).toEqual(['Brooke', 'got', 'to', 'cook', 'with', 'Christina', 'Tosi']);
    for (let i = 1; i < words.length; i++) expect(words[i]!.startSec).toBeGreaterThanOrEqual(words[i - 1]!.endSec - 1e-9);
  });

  it('keeps the recognizer words when the two transcripts are not of the same speech', () => {
    const captions: TimedSpeechCue[] = [{ startSec: 0, endSec: 4, text: 'Bienvenidos a todos al programa de hoy' }];
    const heard = [heardLine('Welcome everybody to the show today', 0)];
    expect(timeCaptionWords(captions, heard, 0, 10)).toBeNull();
    expect(agreement(['a', 'b'], ['a', 'c'], [0, 1])).toBe(0.5);
  });

  it('reads a styled track that repeats or rolls each line once', () => {
    const captions: TimedSpeechCue[] = [
      { startSec: 126.4, endSec: 127.6, text: 'I am here in a hospital.' },
      { startSec: 126.4, endSec: 127.6, text: 'I am here in a hospital.' },
      { startSec: 127.6, endSec: 129, text: 'Volunteering at the hospital. By' },
      { startSec: 127.6, endSec: 129, text: 'Volunteering at the hospital.' },
    ];
    expect(withoutRepeatedLines(captions).map((cue) => cue.text)).toEqual(['I am here in a hospital.', 'Volunteering at the hospital. By']);
    const timed = timeCaptionWords(captions, [heardLine('When here in a hospital. Volunteering at the hospital. By', 126.5, 0.25)], 120, 140)!;
    expect(timed.map((cue) => cue.text)).toEqual(['I am here in a hospital.', 'Volunteering at the hospital. By']);
  });

  it('drops a trailing speaker mark from a line', () => {
    const timed = timeCaptionWords([{ startSec: 0, endSec: 2, text: "What's your name? - Ellen. -" }], [heardLine("What's your name? Ellen.", 0)], 0, 5)!;
    expect(timed[0]!.text).toBe("What's your name? - Ellen.");
  });

  it('merges only whole repeated words, and tells Hindi vowel signs apart', () => {
    const lines: TimedSpeechCue[] = [
      { startSec: 0, endSec: 2, text: 'thinking about it' },
      { startSec: 1, endSec: 3, text: 'in' },
    ];
    expect(withoutRepeatedLines(lines).map((cue) => cue.text)).toEqual(['thinking about it', 'in']);
    // के, का and की differ only by their vowel sign: they must not count as the same word.
    expect(alignWords(['के', 'का'], ['की', 'का'])).toEqual([0, 1]);
    expect(agreement(['के', 'का'], ['की', 'का'], [0, 1])).toBe(0.5);
    expect(agreement(['café'], ['cafe'], [0])).toBe(1);
  });

  it('returns nothing without caption lines in the span', () => {
    expect(timeCaptionWords([], [heardLine('hello there', 0)], 0, 5)).toBeNull();
    expect(timeCaptionWords([{ startSec: 50, endSec: 52, text: 'later line' }], [heardLine('hello there', 0)], 0, 5)).toBeNull();
  });
});

import { rightsAnswer } from '../engines/editing/replays.js';

describe('Rights answer on a start request', () => {
  it('stops only an explicit refusal; an older client that sends nothing is logged as such', () => {
    expect(rightsAnswer({ rightsConfirmed: true })).toBe('CONFIRMED');
    expect(rightsAnswer({ rightsConfirmed: false })).toBe('REFUSED');
    expect(rightsAnswer({ url: 'x' })).toBe('NOT_SENT');
    expect(rightsAnswer(null)).toBe('NOT_SENT');
  });
});
