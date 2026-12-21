import { describe, expect, it } from 'vitest';
import type { TimedSpeechCue } from '@clip-network/clip-engine';
import {
  hookStrength, isFillerLine, isSloppyTitle, shiftCue, trimFillerEdges, usableModelTitle,
} from '../engines/editing/clip-context.js';
import { padToPauses, parseTranscript, selectHighlights, type SelectedHighlight } from '../engines/editing/source-automation.js';
import { speechTitle } from '../engines/editing/clip-titles.js';
import { CATEGORY_LINES } from '../engines/trends/trend-caption.js';

/** Lines 3 s long, 0.3 s apart, from `at` (recording seconds). */
function speech(lines: string[], at = 100): TimedSpeechCue[] {
  return lines.map((text, i) => ({ startSec: at + i * 3.3, endSec: at + i * 3.3 + 3, text }));
}
/** A moment over all of `cues`, its lines on its own clock. */
function moment(cues: TimedSpeechCue[]): SelectedHighlight {
  const startSec = cues[0]!.startSec;
  return {
    startSec, endSec: cues.at(-1)!.endSec, rank: 50, contentType: 'CONVERSATION',
    transcript: cues.map((c) => c.text).join(' '), cues: cues.map((c) => shiftCue(c, -startSec)),
  };
}

describe('Filler at the edges of a clip', () => {
  it('knows a line of filler from a line that says something, and keeps reactions', () => {
    for (const line of ['Yeah.', 'Um, okay so', 'All right. Yeah.', 'You know, I mean, right?', 'Mhm.']) expect(isFillerLine(line)).toBe(true);
    for (const line of ['Yeah, I quit that day.', 'So we rebuilt it.', 'haha', 'No way!', 'Okay so the engine exploded.']) expect(isFillerLine(line)).toBe(false);
  });

  it('drops filler lines before the story and after the payoff', () => {
    const cues = speech(['Yeah.', 'Okay so.', 'I got food poisoning on the plane to the audition.', 'I went straight from the airport to the hospital.',
      'Then I played the show the next night anyway.', 'All right. Yeah.']);
    const trimmed = trimFillerEdges(moment(cues), 8);
    expect(trimmed.transcript).toBe('I got food poisoning on the plane to the audition. I went straight from the airport to the hospital. Then I played the show the next night anyway.');
    expect(trimmed.startSec).toBe(cues[2]!.startSec);
    expect(trimmed.endSec).toBe(cues[4]!.endSec);
    expect(trimmed.cues[0]!.startSec).toBe(0);
  });

  it('keeps a laugh after the payoff and never trims below the minimum length', () => {
    const cues = speech(['I lost the whole save file.', 'Three hundred hours.', 'haha']);
    expect(trimFillerEdges(moment(cues), 5).transcript.endsWith('haha')).toBe(true);
    const short = speech(['Yeah.', 'I lost the whole save file.', 'Yeah.']);
    expect(trimFillerEdges(moment(short), 8)).toEqual(moment(short));
  });

  it('drops hesitations at the start of the first line when its words are timed', () => {
    const first: TimedSpeechCue = {
      startSec: 100, endSec: 103, text: 'Um, so the reason I quit',
      words: [
        { startSec: 100, endSec: 100.4, text: 'Um,' }, { startSec: 100.5, endSec: 100.8, text: 'so' }, { startSec: 101, endSec: 101.3, text: 'the' },
        { startSec: 101.3, endSec: 101.8, text: 'reason' }, { startSec: 101.8, endSec: 102, text: 'I' }, { startSec: 102, endSec: 103, text: 'quit' },
      ],
    };
    const cues = [first, ...speech(['was the night shift.', 'Nobody should work like that.', 'I mean it.'], 103.3)];
    const trimmed = trimFillerEdges(moment(cues), 8);
    expect(trimmed.startSec).toBe(101);
    expect(trimmed.transcript.startsWith('The reason I quit was the night shift.')).toBe(true);
    // Every time, word times included, is now on the trimmed clip's clock.
    expect(trimmed.cues[0]!.startSec).toBe(0);
    expect(trimmed.cues[0]!.words![0]!.startSec).toBe(0);
    expect(trimmed.cues[1]!.startSec).toBeCloseTo(2.3);
  });
});

describe('Clips end on a whole thought', () => {
  it('ends on the last finished sentence when the last line stops mid-sentence', () => {
    const cues = speech(['My dad left when I was five.', 'I grew up with my grandmother.', 'She taught me everything.',
      'I never really had a dad growing']);
    const trimmed = trimFillerEdges(moment(cues), 8);
    expect(trimmed.transcript.endsWith('She taught me everything.')).toBe(true);
    expect(trimmed.endSec).toBeCloseTo(cues[2]!.endSec);
  });

  it('keeps the ending when cutting back would lose too much, when it is a reaction, or when nothing is punctuated', () => {
    const tooMuch = speech(['It started here.', 'and then we kept going and going', 'and it never stopped at all', 'and on']);
    expect(trimFillerEdges(moment(tooMuch), 8)).toEqual(moment(tooMuch));
    const laugh = speech(['He fell off the stage.', 'Everyone saw it.', 'The whole crowd.', 'hahaha']);
    expect(trimFillerEdges(moment(laugh), 8).transcript.endsWith('hahaha')).toBe(true);
    const bare = speech(['we went there', 'and it was fine', 'then we left', 'and drove home']);
    expect(trimFillerEdges(moment(bare), 8)).toEqual(moment(bare));
  });
});

describe('Portuguese "um" is a word, not a hesitation', () => {
  const timed = (text: string, at = 100): TimedSpeechCue => {
    const words = text.split(' ').map((w, i) => ({ startSec: at + i * 0.4, endSec: at + i * 0.4 + 0.35, text: w }));
    return { startSec: at, endSec: words.at(-1)!.endSec, text, words };
  };
  it('keeps "Um milhão" whole and still drops an English "Um,"', () => {
    const pt = [timed('Um milhão de pessoas perdeu tudo'), ...speech(['naquele dia.', 'Ninguém avisou.', 'Foi assim que tudo começou.'], 103.3)];
    expect(trimFillerEdges(moment(pt), 8).transcript.startsWith('Um milhão')).toBe(true);
    const en = [timed('Um the reason I quit was'), ...speech(['the night shift.', 'Nobody should work like that.', 'I mean it.'], 103.3)];
    expect(trimFillerEdges(moment(en), 8).transcript.startsWith('The reason I quit')).toBe(true);
  });
});

describe('Hook strength of the opening seconds', () => {
  it('ranks a question, a stake or a number above throat-clearing', () => {
    const strong = [
      'Why did nobody tell me this before I signed the contract?',
      'I lost 40 thousand dollars in one night.',
      'The worst mistake I made was quitting too early.',
    ];
    const weak = ['Um, okay, so, let me just pull this up real quick.', 'Hey guys welcome back to the stream.', 'Yeah. So anyway.'];
    for (const s of strong) for (const w of weak) expect(hookStrength(s)).toBeGreaterThan(hookStrength(w));
    expect(hookStrength('Hey guys welcome back to the stream.')).toBeLessThan(0);
  });

  it('prefers the window that opens on the hook when both stand alone', () => {
    const cues = speech([
      'Okay so let me just start with some background on the company and the team.',
      'Why did we lose 3 million dollars in a single week of trading on that market?',
      'Because nobody checked the one setting that doubled every order we placed that week.',
      'We found it on a Sunday night after the third alert came in from the bank.',
    ], 300);
    const [pick] = selectHighlights({ durationSec: 1200, cues }, () => 60);
    expect(pick?.transcript.startsWith('Why did we lose 3 million dollars')).toBe(true);
  });
});

describe('Generated-sounding titles', () => {
  it('refuses the generic headline vocabulary, emoji and "Topic: The Point" shapes', () => {
    for (const title of [
      'Unlocking Mastery: The Power of In-Person Learning',
      'Navigating the Pain of Love Through Emotional Blues',
      'Unbelievable Journey to Fame 🎵🌟',
      'Recording Philosophy: Embrace Imperfection',
      'Transforming Grief: Finding Meaning Amidst Loss',
    ]) {
      expect(isSloppyTitle(title)).toBe(true);
      expect(usableModelTitle(title)).toBeUndefined();
    }
    for (const title of ['Jeff Beck said solo, so she played one', 'He lent me his white jazz bass', 'Food poisoning on the way to the audition']) {
      expect(usableModelTitle(title)).toBe(title);
    }
  });

  it('titles from what was said, skipping filler lines and emoji', () => {
    expect(speechTitle('Yeah, yeah, okay, all right. Unlock your creative journey today! He showed up with a truckload of old basses 🎸.'))
      .toBe('He showed up with a truckload of old basses');
  });

  it('keeps bait and unverifiable claims out of the post caption lines', () => {
    const lines = Object.values(CATEGORY_LINES).flat();
    expect(lines.some((line) => /watch till the end|hits different|nobody was ready|chat could not/i.test(line))).toBe(false);
  });
});

describe('Clocks and lengths', () => {
  it('moves word times with their line', () => {
    const cue: TimedSpeechCue = { startSec: 500, endSec: 502, text: 'hi there', words: [{ startSec: 500, endSec: 501, text: 'hi' }, { startSec: 501, endSec: 502, text: 'there' }] };
    expect(shiftCue(cue, -500)).toEqual({ startSec: 0, endSec: 2, text: 'hi there', words: [{ startSec: 0, endSec: 1, text: 'hi' }, { startSec: 1, endSec: 2, text: 'there' }] });
  });

  it('puts the words of a picked moment on the clip clock, so its captions play in the clip', () => {
    const lines = ['The engine exploded on the pad during the very first test.', 'Nobody was hurt but the whole stand was gone in seconds.',
      'So we rebuilt everything from scratch in only three days.'];
    const cues: TimedSpeechCue[] = lines.map((text, i) => {
      const startSec = 600 + i * 6;
      const parts = text.split(' ');
      const step = 5.5 / parts.length;
      return { startSec, endSec: startSec + 5.5, text, words: parts.map((w, j) => ({ startSec: startSec + j * step, endSec: startSec + (j + 1) * step, text: w })) };
    });
    const [pick] = selectHighlights({ durationSec: 1200, cues }, () => 60);
    expect(pick).toBeDefined();
    for (const cue of pick!.cues) for (const word of cue.words ?? []) {
      expect(word.startSec).toBeGreaterThanOrEqual(cue.startSec - 0.01);
      expect(word.endSec).toBeLessThanOrEqual(cue.endSec + 0.01);
    }
  });

  it('ends an over-long clip after its last whole line instead of mid-word', () => {
    const cues = speech(['First line here.', 'Second line here.', 'Third line here.', 'Fourth line runs past the limit.'], 0);
    const padded = padToPauses(moment(cues), cues, 600, [], 10);
    expect(padded.endSec).toBeCloseTo(cues[2]!.endSec);
  });

  it('reads back moments longer than a minute (longer presets and the cascade make them)', () => {
    const cues = speech(Array.from({ length: 30 }, (_, i) => `Sentence number ${i} of a long story.`), 0);
    const long = moment(cues);
    expect(long.endSec - long.startSec).toBeGreaterThan(60);
    expect(() => parseTranscript({ durationSec: 600, cues, highlights: [long] })).not.toThrow();
  });
});

describe('Stutters in a title', () => {
  it('says a stuttered phrase once, and leaves ordinary lines alone', () => {
    expect(speechTitle('That was that was that was the moment nobody else saw coming?')).toBe('That was the moment nobody else saw coming?');
    expect(speechTitle('Trust is is the proof of the pudding for every single customer.')).toBe('Trust is the proof of the pudding for every single customer');
    expect(speechTitle('This is a normal sentence about the chip business in India today.')).toBe('This is a normal sentence about the chip business in India today');
  });
});
