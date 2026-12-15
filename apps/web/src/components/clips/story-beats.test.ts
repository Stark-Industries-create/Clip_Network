import { describe, expect, it } from 'vitest';
import { beatSpan, readStoryBeats } from './story-beats';

describe('story beats from the API', () => {
  it('keeps the beats that parse, in time order', () => {
    const beats = readStoryBeats([
      { kind: 'PAYOFF', startSec: 20, endSec: 30, text: 'So now it works.' },
      { kind: 'HOOK', startSec: 0, endSec: 2, text: 'Nobody tells you this.' },
      { kind: 'PEAK', startSec: 5, endSec: 4, text: 'Backwards' },
      { kind: 'TWIST', startSec: 6, endSec: 8, text: 'Unknown' },
    ]);
    expect(beats?.map((beat) => beat.kind)).toEqual(['HOOK', 'PAYOFF']);
    expect(readStoryBeats(null)).toBeNull();
    expect(readStoryBeats([])).toBeNull();
  });

  it('places a beat on the timeline, clamped to its length', () => {
    expect(beatSpan({ kind: 'PEAK', startSec: 10, endSec: 15, text: '' }, 20)).toEqual({ left: 50, width: 25 });
    expect(beatSpan({ kind: 'PAYOFF', startSec: 18, endSec: 31, text: '' }, 20)).toEqual({ left: 90, width: 10 });
  });
});
