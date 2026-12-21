import { describe, expect, it } from 'vitest';
import { contextSound, indexEpisodeVisuals, planContextPanels } from '../context-panels.js';

const cue = (text: string, startSec: number) => ({ text, startSec, endSec: startSec + 0.4 });
const library = [
  { id: 'a', tags: ['solar panels'], still: false },
  { id: 'b', tags: ['battery'], still: true },
];
const speech = [cue('Solar', 5), cue('panels!', 5.5), cue('battery', 7), cue('battery', 13)];

describe('context panels', () => {
  it('matches phrases across cues, spaces the inserts and never repeats an asset', () => {
    const panels = planContextPanels([...speech, cue('battery', 21)], library, 30);
    expect(panels.map(p => p.assetId)).toEqual(['a','b']);
    expect(panels[1]?.atSec).toBeCloseTo(12.82);
    expect(planContextPanels(speech, library, 30, 1)).toHaveLength(1);
    expect(contextSound([{ atSec: 5, preset: 'SWIPE', gainDb: -9 }], panels)
      .map(c => c.preset)).toEqual(['WHOOSH','SWIPE']);
  });

  it('keeps the speaker for unrelated footage, long pauses and short clips', () => {
    expect(planContextPanels([cue('solar', 4), cue('panels', 8)], library, 22)).toEqual([]);
    expect(planContextPanels([cue('batteries', 5)], library, 22)).toEqual([]);
    expect(planContextPanels(speech, library, 7)).toEqual([]);
    expect(planContextPanels(speech, [], 20)).toEqual([]);
  });

  it('uses source offsets and excludes footage already in the clip', () => {
    const assets = indexEpisodeVisuals([0,5,10].map(start => ({start,end:start+4,motion:start})),
      [cue('rainforest',101),cue('river',106),cue('waterfall',111)], 100, 106, 109);
    expect(assets.map(a => [a.tags,a.still])).toEqual([[['rainforest'],true],[['waterfall'],false]]);
  });

  it('anchors a screenshot near the matching word before the next subject appears', () => {
    const [shot] = indexEpisodeVisuals([{ start: 5, end: 6.9, motion: 15 }],
      [cue('camera', 104.9), cue('tripod', 106.2)], 100, 124, 145);
    expect(shot?.still).toBe(true);
    expect(shot?.anchors.get('camera')).toBeCloseTo(5.38);
    expect(shot?.anchors.get('tripod')).toBeCloseTo(6.68);
  });
});
