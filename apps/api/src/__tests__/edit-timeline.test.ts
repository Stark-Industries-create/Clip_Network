import { describe, expect, it } from 'vitest';
import {
  coordinateEmphasis, planEditTimeline, planJumpCuts, planZoomRhythm, reviewEdit, speechTrim, type TimedSpeechCue,
} from '@clip-network/clip-engine';

// A six-second cut: a filler, a short claim, a pause, a reaction line, then the crowd keeps cheering.
const heard: TimedSpeechCue[] = [
  {
    startSec: 0.9, endSec: 2.6, text: 'Um, we won the championship!',
    words: [
      { startSec: 0.9, endSec: 1.2, text: 'Um,' }, { startSec: 1.5, endSec: 1.7, text: 'we' },
      { startSec: 1.7, endSec: 1.9, text: 'won' }, { startSec: 1.9, endSec: 2.0, text: 'the' },
      { startSec: 2.0, endSec: 2.6, text: 'championship!' },
    ],
  },
  {
    startSec: 3.2, endSec: 4.4, text: 'That was unreal',
    words: [
      { startSec: 3.2, endSec: 3.5, text: 'That' }, { startSec: 3.5, endSec: 3.8, text: 'was' },
      { startSec: 3.8, endSec: 4.4, text: 'unreal' },
    ],
  },
];
// The same words after a person fixed the punctuation in the editor.
const typed: TimedSpeechCue[] = heard.map((cue, index) => (index === 1
  ? { ...cue, text: 'That was unreal.', words: cue.words!.map((word, at) => (at === 2 ? { ...word, text: 'unreal.' } : word)) }
  : cue));
const viral = { durationSec: 6, removeFillers: true, zoomRhythm: 'FAST' as const, transitionSec: 0 };

describe('planEditTimeline', () => {
  it('gives the same length for the recogniser words and for captions with fixed punctuation', () => {
    const fromAudio = planEditTimeline({ ...viral, cues: heard })!;
    const fromEditor = planEditTimeline({ ...viral, cues: typed })!;
    expect(fromEditor.durationSec).toBe(fromAudio.durationSec);
    expect(fromEditor.parts).toEqual(fromAudio.parts);
    expect(fromAudio.fillersCut).toBe(1);
    expect(fromAudio.durationSec).toBeLessThan(6);
  });

  it('removes fillers from typed captions too, so the transcript and the cut agree', () => {
    const plan = planEditTimeline({ ...viral, cues: typed })!;
    expect(plan.cues!.map((cue) => cue.text)).toEqual(['We won the championship!', 'That was unreal.']);
    // The first kept word lands right at the start of the finished clip (the hook).
    expect(plan.finishedCues![0]!.words![0]!.startSec).toBeLessThan(0.1);
  });

  it('never infers cuts or audible speech from a display-only track without original timing', () => {
    const plan = planEditTimeline({ ...viral, cues: typed, sourceCues: null })!;
    expect(plan.cut).toBe(false);
    expect(plan.fillersCut).toBe(0);
    expect(plan.finishedSpeech).toBeNull();
    expect(plan.finishedCues).toEqual(typed);
  });

  it('keeps the reaction after the last word when the sound map shows it', () => {
    const wordsOnly = planEditTimeline({ ...viral, cues: heard })!;
    const withSound = planEditTimeline({ ...viral, cues: heard, sound: [{ startSec: 0.85, endSec: 2.7 }, { startSec: 3.1, endSec: 5.9 }] })!;
    expect(wordsOnly.parts.at(-1)!.endSec).toBeCloseTo(4.7, 3);
    expect(withSound.parts.at(-1)!.endSec).toBeGreaterThan(5.8);
    expect(withSound.durationSec).toBeGreaterThan(wordsOnly.durationSec);
  });

  it('leaves the clip whole without a style, and maps times only when something was cut', () => {
    const plain = planEditTimeline({ durationSec: 6, cues: heard })!;
    expect(plain.cut).toBe(false);
    expect(plain.durationSec).toBe(6);
    expect(plain.toFinished(3)).toBe(3);
  });

  it('applies the editor cuts and returns null when they remove everything', () => {
    const cutEnd = planEditTimeline({ durationSec: 6, cuts: [{ startSec: 5, endSec: 6 }] })!;
    expect(cutEnd.durationSec).toBe(5);
    expect(planEditTimeline({ durationSec: 6, cuts: [{ startSec: 0, endSec: 6 }] })).toBeNull();
  });
});

describe('speechTrim reaction guard', () => {
  it('keeps a gasp that runs into the first word and caps the kept reaction after the last', () => {
    const trims = speechTrim(heard, 12, [{ startSec: 0.3, endSec: 2.7 }, { startSec: 3.1, endSec: 12 }]);
    // The sound before "Um" starts 0.6 s ahead of it, so it stays; the tail keeps 2.5 s after "unreal".
    expect(trims).toEqual([{ startSec: 0, endSec: 0.3 }, { startSec: 6.9, endSec: 12 }]);
  });
});

describe('coordinateEmphasis', () => {
  // The planning experiment from the review: a punch-in, a trophy sticker and a cutaway on one line.
  const shots = [{ startSec: 0, endSec: 4, zoom: 1.12 }, { startSec: 4, endSec: 6.5, zoom: 1.25 }, { startSec: 6.5, endSec: 9, zoom: 1 }];
  const trophy = { code: '1f3c6', atSec: 4.29, durationSec: 1.2 };
  const later = { code: '1f602', atSec: 7, durationSec: 1.2 };

  it('lets the cutaway carry the moment: no punch-in or sticker under it', () => {
    const plan = coordinateEmphasis({ zoomShots: shots, punchIns: [], stickers: [trophy, later] }, [{ startSec: 4.3, endSec: 7 }]);
    expect(plan.zoomShots.map((shot) => shot.zoom)).toEqual([1.12, 1.12, 1]);
    expect(plan.stickers).toEqual([later]);
  });

  it('keeps the punch-in and drops only the sticker on it without a cutaway', () => {
    const plan = coordinateEmphasis({ zoomShots: shots, punchIns: [], stickers: [trophy, later] }, []);
    expect(plan.zoomShots).toEqual(shots);
    expect(plan.stickers).toEqual([later]);
  });

  it('drops an older single punch-in under a cutaway', () => {
    const plan = coordinateEmphasis({ zoomShots: [], punchIns: [{ startSec: 4, endSec: 6 }, { startSec: 8, endSec: 9 }], stickers: [] }, [{ startSec: 4.3, endSec: 7 }]);
    expect(plan.punchIns).toEqual([{ startSec: 8, endSec: 9 }]);
  });
});

describe('reviewEdit', () => {
  it('flags a late hook, a letterboxed talk clip, a still picture, a long ending and crowded captions', () => {
    const late: TimedSpeechCue[] = [{ startSec: 2.4, endSec: 4, text: 'Here we go' }];
    const checks = reviewEdit({ durationSec: 12, finishedCues: late, letterboxed: true, gameplay: false, visualChanges: [], wordsPerPage: 8 });
    expect(Object.fromEntries(checks.map((check) => [check.id, check.ok]))).toEqual({
      HOOK: false, FRAMING: false, VISUAL_CHANGE: false, ENDING: false, CAPTION_PACE: false,
    });
    expect(checks.find((check) => check.id === 'VISUAL_CHANGE')!.detail).toContain('12.0 s');
  });

  it('passes a tight edit and treats a letterboxed gameplay picture as intended', () => {
    const plan = planEditTimeline({ ...viral, cues: heard })!;
    const checks = reviewEdit({
      durationSec: plan.durationSec, finishedCues: plan.finishedCues, letterboxed: true, gameplay: true,
      visualChanges: [1.1, 2.2, 3.3], wordsPerPage: 6,
    });
    expect(checks.every((check) => check.ok)).toBe(true);
  });
});

describe('source timing and review regressions', () => {
  const speech: TimedSpeechCue[] = [{
    startSec: 0, endSec: 3, text: 'Today um we won the final.',
    words: [
      { startSec: 0, endSec: 0.9, text: 'Today' }, { startSec: 0.9, endSec: 1.2, text: 'um' },
      { startSec: 1.2, endSec: 1.5, text: 'we' }, { startSec: 1.5, endSec: 2, text: 'won' },
      { startSec: 2, endSec: 2.6, text: 'the' }, { startSec: 2.6, endSec: 3, text: 'final.' },
    ],
  }];

  it.each(['we', 'um', 'Today', 'final.'])('hiding "%s" leaves the audio edit intact', (hide) => {
    const captions = speech.map((cue) => {
      const words = cue.words!.filter((word) => word.text !== hide);
      return { ...cue, words, text: words.map((word) => word.text).join(' ') };
    });
    const plan = planEditTimeline({ ...viral, durationSec: 3, sourceCues: speech, cues: captions })!;
    expect(plan.durationSec).toBe(2.68);
    expect(plan.toFinished(1.35)).toBe(1.03);
    expect(plan.finishedSpeech![0]!.text).toBe('Today we won the final.');
    expect(plan.finishedCues![0]!.text.split(' ')).not.toContain(hide);
    expect(plan.finishedCues![0]!.text).not.toContain('um');
  });

  it('preserves the delayed response across a short pause but ignores a distant scene', () => {
    const sound = planJumpCuts([{ startSec: 3, endSec: 3.8 }], 5);
    const plan = planEditTimeline({ durationSec: 5, pauseParts: sound, sound, cues: speech, zoomRhythm: 'FAST' })!;
    expect(plan.parts).toEqual(sound);
    const distant = planJumpCuts([{ startSec: 3, endSec: 5 }], 7);
    expect(planEditTimeline({ durationSec: 7, pauseParts: distant, sound: distant, cues: speech, zoomRhythm: 'FAST' })!.parts)
      .toEqual([distant[0]]);
  });

  it('snaps the long phrase split to a real word boundary', () => {
    const cue = { startSec: 0, endSec: 8, text: 'Ready now?', words: [
      { startSec: 0, endSec: 4.2, text: 'Ready' }, { startSec: 4.2, endSec: 8, text: 'now?' },
    ] };
    expect(planZoomRhythm([cue], 8, { rhythm: 'STEADY', punchZoom: 1.25 })[1]!.startSec).toBe(4.2);
  });

  it('counts both close-up boundaries and only the uncovered wide intervals', () => {
    const checks = reviewEdit({ durationSec: 10, letterboxed: true, gameplay: false, visualChanges: [],
      finishedCues: null, wordsPerPage: 0, closeUps: [{ startSec: 4, endSec: 6 }, { startSec: 5, endSec: 6 }] });
    expect(checks[0]).toMatchObject({ id: 'FRAMING', ok: false, detail: expect.stringContaining('8.0 s') });
    expect(checks[1]).toMatchObject({ id: 'VISUAL_CHANGE', ok: true, detail: expect.stringContaining('4.0 s') });
  });
});
