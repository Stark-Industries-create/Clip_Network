import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { StoryBeatSchema } from '@clip-network/shared';
import { beatSpan, parseStoryBeat, readStoryBeats } from './story-beats';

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

  it('accepts and rejects exactly what the shared StoryBeatSchema does', () => {
    const seconds = fc.oneof(fc.double({ min: -5, max: 50 }), fc.constantFrom(0, Number.NaN, Infinity), fc.string(), fc.constant(undefined));
    const beat = fc.record({
      kind: fc.oneof(fc.constantFrom('HOOK', 'SETUP', 'PEAK', 'PAYOFF', 'TWIST', ''), fc.integer()),
      startSec: seconds,
      endSec: seconds,
      text: fc.oneof(fc.string({ maxLength: 210 }), fc.constant(null)),
      extra: fc.anything(),
    }, { requiredKeys: [] });
    fc.assert(fc.property(fc.oneof(beat, fc.anything()), (item) => {
      const parsed = StoryBeatSchema.safeParse(item);
      expect(parseStoryBeat(item)).toEqual(parsed.success ? parsed.data : null);
    }), { numRuns: 2000 });
  });
});
