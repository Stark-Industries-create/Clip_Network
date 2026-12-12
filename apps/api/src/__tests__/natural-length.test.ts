import { describe, expect, it } from 'vitest';
import { AUTO_CLIP_LENGTHS, clipLengthsFor, durationFitScore } from '@clip-network/shared';
import { chooseForWorkspace, pickForRecording, selectHighlight, selectHighlights, type SelectedHighlight } from '../engines/editing/source-automation.js';

/** Lines spoken back to back from `startSec`, each `lineSec` long with `gapSec` of silence between them. */
function spoken(lines: readonly string[], startSec: number, lineSec = 4, gapSec = 0.3) {
  return lines.map((text, i) => ({ startSec: startSec + i * (lineSec + gapSec), endSec: startSec + i * (lineSec + gapSec) + lineSec, text }));
}

const WEATHER = [
  'The weather forecast for the weekend looks rainy and cold across the whole region.',
  'Farmers near the river are moving their sheep onto higher fields before the storm.',
  'Schools may open late on Monday if the roads freeze over during the night.',
  'Most shops in town plan to keep normal hours despite the warnings from officials.',
];

const STORY = [
  'Last summer my brother rented a tiny boat for our fishing trip on the lake.',
  'We packed sandwiches, two rods, a radio and far too much sunscreen for one afternoon.',
  'Halfway across the water the engine coughed twice and simply stopped working.',
  'Neither of us knew anything about motors, so we started paddling with our hands.',
  'A family of ducks followed us the entire way, quacking like they were laughing.',
  'After an hour a fisherman in a red canoe rowed over and offered us a rope.',
  'He towed us back to the dock while telling stories about his own disasters.',
  'When we finally reached the shore, the rental owner just shook his head slowly.',
  'He pointed at the fuel gauge, which had been sitting on empty the whole time.',
  'My brother still insists the gauge was broken, but nobody in our family believes him.',
];

describe('automatic clip length follows the moment', () => {
  it('ends a short punchy moment early instead of padding it with unrelated speech', () => {
    const joke = [
      { startSec: 100, endSec: 104.5, text: 'My dog ate the entire birthday cake before anyone even sang.' },
      // A loud laugh, then a long silence before the talk moves on.
      { startSec: 104.8, endSec: 109, text: 'Honestly, he looked prouder than any guest at that party!' },
    ];
    const cues = [...joke, ...spoken(WEATHER, 112)];
    const picks = selectHighlights({ durationSec: 1800, cues, peaks: [105.5] }, () => 100);
    const clip = picks.find((pick) => pick.startSec <= 100 && pick.endSec > 100);
    expect(clip).toBeDefined();
    expect(clip!.endSec).toBeLessThanOrEqual(109.6);
    expect(clip!.endSec - clip!.startSec).toBeLessThan(12);
    expect(clip!.transcript).not.toMatch(/weather/);
  });

  it('lets a continuing story run long and end on a sentence end followed by a pause', () => {
    const story = spoken(STORY, 200);
    const storyEnd = story.at(-1)!.endSec;
    // Two seconds of silence after the punchline, then a different subject.
    const cues = [...story, ...spoken(WEATHER, storyEnd + 2)];
    const picks = selectHighlights({ durationSec: 600, cues }, () => 100);
    const clip = picks.find((pick) => pick.startSec < storyEnd && pick.endSec > 200);
    expect(clip).toBeDefined();
    expect(clip!.endSec - clip!.startSec).toBeGreaterThan(32);
    expect(clip!.endSec - clip!.startSec).toBeLessThanOrEqual(AUTO_CLIP_LENGTHS.padMaxSec);
    // The cut lands in the pause just after the last sentence of the story, not in the next subject.
    expect(clip!.endSec).toBeGreaterThanOrEqual(storyEnd);
    expect(clip!.endSec).toBeLessThan(storyEnd + 1);
    expect(clip!.transcript).toMatch(/believes him\.$/);
  });

  it('does not stop a story at a pause when the next line leans back on it', () => {
    const lines = [...STORY.slice(0, 4), 'And then a family of ducks followed us the entire way, quacking like they were laughing.', ...STORY.slice(5)];
    // A long breath before the "And then..." line: still the same thought.
    const cues = lines.map((text, i) => {
      const startSec = 200 + i * 4.3 + (i >= 4 ? 1.5 : 0);
      return { startSec, endSec: startSec + 4, text };
    });
    const clip = selectHighlight(cues, () => 100, [], 600);
    expect(clip).toBeDefined();
    expect(clip!.endSec).toBeGreaterThan(cues[4]!.endSec);
  });

  it('does not penalise any natural length in the automatic preset', () => {
    for (const sec of [9, 22, 32, 45, 58]) expect(durationFitScore(sec, AUTO_CLIP_LENGTHS)).toBe(100);
    expect(durationFitScore(4, AUTO_CLIP_LENGTHS)).toBe(50);
  });
});

describe('fixed and custom presets keep their target', () => {
  it('leaves the natural length off every preset but the automatic one', () => {
    for (const preset of ['15', '30', '45', '60', '90', '120']) expect(clipLengthsFor({ durationPreset: preset }).naturalLength).toBeUndefined();
    expect(clipLengthsFor({ durationPreset: 'CUSTOM', customMinSec: 20, customMaxSec: 40 }).naturalLength).toBeUndefined();
    const thirty = clipLengthsFor({ durationPreset: '30' });
    expect(durationFitScore(30, thirty)).toBe(100);
    expect(durationFitScore(21, thirty)).toBe(0);
  });

  it('still cuts a long story to the chosen length', () => {
    const story = spoken(STORY, 200);
    const cues = [...story, ...spoken(WEATHER, story.at(-1)!.endSec + 2)];
    const lengths = clipLengthsFor({ durationPreset: '30' });
    const picks = selectHighlights({ durationSec: 600, cues }, () => 100, undefined, lengths);
    expect(picks.length).toBeGreaterThan(0);
    for (const pick of picks) expect(pick.endSec - pick.startSec).toBeLessThanOrEqual(lengths.padMaxSec);
    const short = selectHighlight(cues, () => 100, [], 600, lengths);
    expect(short!.endSec - short!.startSec).toBeLessThanOrEqual(lengths.maxSec);
    expect(short!.endSec - short!.startSec).toBeGreaterThanOrEqual(lengths.minSec);
  });

  it('the same window search without the natural length aims near the target as before', () => {
    const story = spoken(STORY, 200);
    const { naturalLength, ...fixed } = AUTO_CLIP_LENGTHS;
    expect(naturalLength).toBeDefined();
    const clip = selectHighlight(story, () => 100, [], 600, fixed);
    expect(Math.abs(clip!.endSec - clip!.startSec - fixed.targetSec)).toBeLessThan(5);
  });
});

describe('natural ends and shared candidates', () => {
  it('stops at the first natural end even when the window ending there is not kept', () => {
    const cues = [
      { startSec: 100, endSec: 113, text: 'My neighbour painted his whole garage bright purple last weekend, and the first moment ends here.' },
      // After a real pause, a new moment whose lines open in lower case, so no window may start inside it.
      { startSec: 114.5, endSec: 119, text: 'meanwhile the bakery downstairs started selling square doughnuts with jam.' },
      { startSec: 119.3, endSec: 124, text: 'customers queued around the block for hours to try a single bite.' },
    ];
    // The window that ends at the first natural end scores nothing, so it is dropped; it must not grow into the
    // next moment instead.
    const score = (text: string) => (text.endsWith('the first moment ends here.') ? 0 : 100);
    expect(selectHighlight(cues, score, [], 600)).toBeUndefined();
  });

  it('answers pause and peak questions quickly on a long stream', () => {
    const cues = Array.from({ length: 500 }, (_, i) => ({
      startSec: i * 9.6, endSec: i * 9.6 + 4.5,
      text: `${STORY[i % STORY.length]!.replace(/\.$/, '')} on day ${i}.`,
    })).flatMap((cue) => [cue, { startSec: cue.endSec + 0.3, endSec: cue.endSec + 4.8, text: WEATHER[Math.round(cue.startSec) % WEATHER.length]! }]);
    const durationSec = 500 * 9.6;
    // As many measured silences and loud moments as an eight-hour stream carries (200 000 and 20 000).
    const pauses = Array.from({ length: 200_000 }, (_, i) => ({ startSec: i * 0.024, endSec: i * 0.024 + 0.01 }));
    const peaks = Array.from({ length: 20_000 }, (_, i) => i * 0.24);
    const started = Date.now();
    const picks = selectHighlights({ durationSec, cues, pauses, peaks }, () => 50);
    expect(picks.length).toBeGreaterThan(0);
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 60_000);

  it('reuses shared rule picks only for the automatic length; a fixed preset gets its own scan', () => {
    const story = spoken(STORY, 200);
    const cues = [...story, ...spoken(WEATHER, story.at(-1)!.endSec + 2)];
    // A shared rule pick (no model hook grade) of 25 s: inside the 30 s preset's range, but not aimed at it.
    const shared: SelectedHighlight = {
      startSec: 200, endSec: 225, transcript: STORY.slice(0, 6).join(' '), cues: [], rank: 50, contentType: 'COMMENTARY',
    };
    const manifest = { durationSec: 600, cues, highlights: [shared] };
    const pass = () => ({ passed: true, score: 50, matchedTopics: [] as string[] });
    const thirty = clipLengthsFor({ durationPreset: '30' });

    expect(chooseForWorkspace(manifest, pass)[0]).toMatchObject({ startSec: 200, endSec: 225 });
    const own = chooseForWorkspace(manifest, pass, { lengths: thirty, weights: null });
    expect(own.length).toBeGreaterThan(0);
    expect(own.some((pick) => pick.startSec === 200 && pick.endSec === 225)).toBe(false);
    for (const pick of own) expect(pick.endSec - pick.startSec).toBeLessThanOrEqual(thirty.padMaxSec);
    expect(pickForRecording(manifest, () => 50, thirty).some((pick) => pick.endSec === 225)).toBe(false);
    expect(pickForRecording(manifest, () => 50, AUTO_CLIP_LENGTHS)).toEqual([shared]);

    // A model-ranked candidate that fits the range is still reused.
    const ranked = { ...shared, scores: { hook: 80 } };
    expect(pickForRecording({ ...manifest, highlights: [ranked] }, () => 50, thirty)).toEqual([ranked]);
  });
});
