import { describe, expect, it } from 'vitest';
import { EditPlanSchema, readEditPlan } from '@clip-network/shared';
import { buildEditPlan, choosePunchIns, planStoryBeats, planZoomRhythm, type TimedSpeechCue } from '@clip-network/clip-engine';

const line = (startSec: number, endSec: number, text: string): TimedSpeechCue => ({ startSec, endSec, text });

// A 30 s clip: an opening line, two lines of context, the turn, a line after it, and the closing line.
const cues = [
  line(0.1, 2.4, 'Nobody tells you this about money.'),
  line(2.8, 6.5, 'I spent ten years saving the slow way.'),
  line(7, 11.8, 'Every month the same plan, the same account.'),
  line(12.4, 15.9, 'Then I lost it all in one week!'),
  line(16.5, 22, 'It took a long time to see what went wrong.'),
  line(22.6, 29.4, 'So now I keep it simple and it works.'),
];

describe('story beats', () => {
  it('finds the hook, setup, peak and payoff of a clip in viewer order', () => {
    const beats = planStoryBeats(cues, 30);
    expect(beats.map((beat) => beat.kind)).toEqual(['HOOK', 'SETUP', 'PEAK', 'PAYOFF']);
    expect(beats[0]).toMatchObject({ startSec: 0, endSec: 2.4, text: 'Nobody tells you this about money.' });
    expect(beats[1]).toMatchObject({ startSec: 2.4, endSec: 12.4 });
    expect(beats[2]).toMatchObject({ startSec: 12.4, endSec: 15.9, text: 'Then I lost it all in one week!' });
    expect(beats[3]).toMatchObject({ startSec: 22.6, endSec: 30 });
  });

  it('never makes a short reaction the peak, and folds a closing reaction into the payoff', () => {
    const beats = planStoryBeats([...cues.slice(0, 3), line(12, 12.5, 'Ah!'), cues[3]!, cues[4]!, line(23, 25, 'He can do it.'), line(26, 27, 'Okay.')], 30);
    expect(beats.find((beat) => beat.kind === 'PEAK')?.text).toBe('Then I lost it all in one week!');
    expect(beats.at(-1)).toMatchObject({ kind: 'PAYOFF', startSec: 23, endSec: 30, text: 'He can do it.' });
  });

  it('caps a long opening line at 30% of the clip', () => {
    const beats = planStoryBeats([line(0, 14, 'One very long opening thought that keeps going'), ...cues.slice(3)], 30);
    expect(beats[0]).toMatchObject({ kind: 'HOOK', endSec: 9 });
  });

  it('splits sentences on a long pause when the recogniser left out punctuation', () => {
    const plain = cues.map((cue) => ({ ...cue, text: cue.text.replace(/[.!?]$/, '') }));
    expect(planStoryBeats(plain, 30).map((beat) => beat.kind)).toEqual(['HOOK', 'SETUP', 'PEAK', 'PAYOFF']);
  });

  it('has no beats for a short clip or one with too few sentences', () => {
    expect(planStoryBeats(cues.slice(0, 2), 7)).toEqual([]);
    expect(planStoryBeats(cues.slice(0, 2), 30)).toEqual([]);
    expect(planStoryBeats(null, 30)).toEqual([]);
  });

  it('stores a plan that the shared schema reads back, and refuses one from an unknown format', () => {
    const plan = buildEditPlan([{ startSec: 0, endSec: 12.345 }, { startSec: 14, endSec: 32 }], planStoryBeats(cues, 30));
    expect(EditPlanSchema.parse(plan)).toEqual(plan);
    expect(plan.segments[0]).toEqual({ startSec: 0, endSec: 12.35 });
    expect(readEditPlan(JSON.parse(JSON.stringify(plan)))).toEqual(plan);
    expect(readEditPlan({ ...plan, schemaVersion: 2 })).toBeNull();
  });

  it('gives the peak the punch-in, with a zoom rhythm and without one', () => {
    const calm = cues.map((cue) => ({ ...cue, text: cue.text.replace('!', '.').replace('ten ', '') }));
    const peak = { startSec: 16.5, endSec: 22 };
    const shots = planZoomRhythm(calm, 30, { rhythm: 'STEADY', punchZoom: 1.3, peak });
    const top = Math.max(...shots.map((shot) => shot.zoom));
    expect(shots.find((shot) => shot.startSec === 16.5)?.zoom).toBe(top);
    expect(planZoomRhythm(calm, 30, { rhythm: 'STEADY', punchZoom: 1.3 }).find((shot) => shot.startSec === 16.5)?.zoom).not.toBe(top);
    const motion = { punchIns: 1, punchInZoomPct: 130 } as Parameters<typeof choosePunchIns>[2];
    expect(choosePunchIns(calm, 30, motion, [], peak)[0]?.startSec).toBe(16.5);
  });
});
