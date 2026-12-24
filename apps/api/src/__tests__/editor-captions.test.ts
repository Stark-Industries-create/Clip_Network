import { describe, expect, it } from 'vitest';
import { remapCues, subtractRanges, type TimedSpeechCue } from '@clip-network/clip-engine';
import { DEFAULT_EDITING_STYLE_SPEC, type EditingStyleSpec } from '@clip-network/shared';
import { buildEditorCaptionAss, previewScene, type EditorCaptionInput } from '../engines/editing/editor-captions.js';
import { captionAss, manualShot, soloFraming, pauseCacheKey, textsOnTimeline, placeCaptionsAtSeam, placeCaptionsOutsideScene, sectionCacheFolder } from '../engines/editing/render-clip.js';

const cues: TimedSpeechCue[] = [
  { startSec: 0.4, endSec: 2.1, text: 'this is the first line', words: [
    { startSec: 0.4, endSec: 0.7, text: 'this' }, { startSec: 0.7, endSec: 0.9, text: 'is' },
    { startSec: 0.9, endSec: 1.1, text: 'the' }, { startSec: 1.1, endSec: 1.6, text: 'first' }, { startSec: 1.6, endSec: 2.1, text: 'line' },
  ] },
  { startSec: 3.0, endSec: 4.6, text: 'and here is another', words: [
    { startSec: 3.0, endSec: 3.3, text: 'and' }, { startSec: 3.3, endSec: 3.7, text: 'here' },
    { startSec: 3.7, endSec: 3.9, text: 'is' }, { startSec: 3.9, endSec: 4.6, text: 'another' },
  ] },
];
const shots = [{ start: 2.8, end: 5, center: 0.3 }];

/**
 * The caption decisions `produceClipMedia` made before they were shared with the editor, written out here
 * as a reference: if either side drifts, the preview would no longer match the export.
 */
function renderReference(input: EditorCaptionInput) {
  const twoSpeaker = input.clip.layout === 'TWO_SPEAKER_SPLIT';
  const speakerFaces = input.framing?.faces ?? [];
  const speakerShots = input.framing && !(twoSpeaker && speakerFaces.length === 2) ? input.framing.shots : [];
  const split = twoSpeaker && speakerFaces.length === 2;
  const letterboxed = !input.cropped && !input.facecam && !split &&
    (input.clip.layout !== 'CENTER_CROP_9_16' || input.clip.automationSourceKey !== null);
  const bottom = !input.look || input.look.captions.position === 'BOTTOM';
  const place = (ass: string) => (split && bottom ? placeCaptionsAtSeam(ass)
    : input.facecam && !input.cropped && bottom ? placeCaptionsAtSeam(ass, undefined, { marginV: 760 })
    : letterboxed && bottom ? placeCaptionsOutsideScene(ass, speakerShots) : ass);
  return place(captionAss(input.cues!, input.look, input.clip.captionStyle as never, input.keywords, input.stickers));
}

function input(overrides: Partial<EditorCaptionInput> & { layout?: string; look?: EditingStyleSpec | null } = {}): EditorCaptionInput {
  const { layout = 'CENTER_CROP_9_16', ...rest } = overrides;
  return {
    clip: { layout, automationSourceKey: 'recordings/abc.mp4', captionStyle: 'HIGH_ENERGY', assScript: '', transcript: 'x', startSec: 100, endSec: 106 },
    look: DEFAULT_EDITING_STYLE_SPEC, keywords: ['line'], stickers: false, cues, cropped: false, facecam: false,
    framing: { shots, faces: [0.3] },
    ...rest,
  };
}

describe('Editor preview captions', () => {
  it('match the render for a letterboxed recording with speaker close-ups', () => {
    const value = input();
    const ass = buildEditorCaptionAss(value);
    expect(ass).toBe(renderReference(value));
    // The first caption is during the wide shot, so it moves below the scene; the second keeps the style's place.
    const dialogue = ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
    expect(dialogue[0]).toContain(',480,');
    expect(dialogue.at(-1)).not.toContain(',480,');
    // Clip time: the first caption starts with the first word, not at the recording's time.
    expect(dialogue[0]).toMatch(/^Dialogue: \d+,0:00:00\.(3|4)\d/);
  });

  it('match the render in the two-speaker split, at the seam and ignoring close-ups', () => {
    const value = input({ layout: 'TWO_SPEAKER_SPLIT', framing: { shots, faces: [0.25, 0.75] } });
    const ass = buildEditorCaptionAss(value);
    expect(ass).toBe(renderReference(value));
    expect(ass.split('\n').filter((line) => line.startsWith('Dialogue:')).every((line) => line.includes(',880,'))).toBe(true);
  });

  it('match the render for a crop box, a facecam split, top captions, stickers and no style', () => {
    const top = { ...DEFAULT_EDITING_STYLE_SPEC, captions: { ...DEFAULT_EDITING_STYLE_SPEC.captions, position: 'TOP' as const } };
    for (const value of [
      input({ cropped: true, framing: null }),
      input({ layout: 'SPLIT_FACECAM_BOTTOM', facecam: true, framing: null }),
      input({ look: top }),
      input({ stickers: true }),
      input({ look: null }),
    ]) {
      expect(buildEditorCaptionAss(value)).toBe(renderReference(value));
    }
  });

  it('place the stored captions when there are no timed words and no style', () => {
    const stored = captionAss(cues, null, 'HIGH_ENERGY');
    const value = input({ look: null, cues: null });
    value.clip = { ...value.clip, assScript: stored };
    expect(buildEditorCaptionAss(value)).toBe(placeCaptionsOutsideScene(stored, shots));
  });

  it('find the export pause plan where the render keeps it, per transition length', () => {
    const clip = { sourceSectionUrl: 'https://www.twitch.tv/videos/1', startSec: 100.25, endSec: 130.5 };
    expect(pauseCacheKey(clip, 0.3)).toBe(`${sectionCacheFolder(clip.sourceSectionUrl)}pauses/v1-100250-130500-t300.json`);
    expect(pauseCacheKey({ ...clip, sourceSectionUrl: null }, 0)).toBeNull();
  });

  it('take cut parts out of the kept parts, dropping slivers', () => {
    expect(subtractRanges([{ startSec: 0, endSec: 10 }], [{ startSec: 2, endSec: 3 }, { startSec: 9.95, endSec: 10 }]))
      .toEqual([{ startSec: 0, endSec: 2 }, { startSec: 3, endSec: 9.95 }]);
    expect(subtractRanges([{ startSec: 0, endSec: 4 }, { startSec: 6, endSec: 10 }], [{ startSec: 3, endSec: 7 }]))
      .toEqual([{ startSec: 0, endSec: 3 }, { startSec: 7, endSec: 10 }]);
    expect(subtractRanges([{ startSec: 0, endSec: 10 }], [{ startSec: 0, endSec: 10 }])).toEqual([]);
  });

  it('move word timings onto the finished timeline with their captions, dropping cut words', () => {
    const [first, second] = remapCues(cues, [{ startSec: 0, endSec: 1.0 }, { startSec: 1.6, endSec: 6 }]);
    // "first" (1.1-1.6) is cut; "line" starts at 1.6, which is 1.0 on the finished timeline.
    expect(first!.words!.map((w) => w.text)).toEqual(['this', 'is', 'the', 'line']);
    expect(first!.text).toBe('this is the line');
    expect(first!.words!.at(-1)).toMatchObject({ startSec: 1, endSec: 1.5 });
    expect(second!.words![0]).toMatchObject({ text: 'and', startSec: 2.4, endSec: 2.7 });
  });

  it('drop captions wholly inside a removed range, even where a transition blends the parts', () => {
    const parts = [{ startSec: 0, endSec: 2.5 }, { startSec: 4.7, endSec: 6 }];
    // The second caption (3.0-4.6) is removed; with a 0.3 s blend it would otherwise squeeze into 2.2-2.5.
    const out = remapCues(cues, parts, 0.3);
    expect(out.map((cue) => cue.text)).toEqual(['this is the first line']);
  });

  it('frame by hand with one close-up over the clip that follows the points, and time text boxes like the render', () => {
    expect(manualShot([{ t: 4, centerX: 0.7 }, { t: 1, centerX: 0.2 }], 10)).toEqual({ start: 0, end: 10, center: 0.2, path: [[1, 0.2], [4, 0.7]] });
    expect(manualShot([{ t: 2, centerX: 0.4 }], 10)).toEqual({ start: 0, end: 10, center: 0.4 });
    const boxes = [
      { id: 'a', text: 'Hello', startSec: 1, endSec: 3, x: 540, y: 300, preset: 'CARD' as const },
      { id: 'b', text: 'Gone', startSec: 4.2, endSec: 4.8, x: 540, y: 300, preset: 'PLAIN' as const },
      { id: 'c', text: 'Hidden', startSec: 1, endSec: 3, x: 540, y: 300, preset: 'PLAIN' as const, hidden: true },
    ];
    // With 4-5 s removed, the second box (inside the cut) is left out and nothing after moves.
    expect(textsOnTimeline(boxes, [{ startSec: 0, endSec: 4 }, { startSec: 5, endSec: 10 }], 0))
      .toEqual([{ text: 'Hello', startSec: 1, endSec: 3, x: 540, y: 300, preset: 'CARD', sizePx: undefined }]);
  });
});

describe('Editor preview scene', () => {
  const base = {
    landscape: false, cropBox: null, facecam: null, pip: false, split: false, faces: [], letterboxed: false, fills: false,
    wideScale: 1, people: undefined, steady: false,
  };
  it('fills the frame when the export does, so the preview is not a strip on black', () => {
    expect(previewScene({ ...base, fills: true, letterboxed: true })).toEqual({ kind: 'fill', centerX: 0.5 });
    expect(previewScene({ ...base, fills: true, steady: true, people: [0.2, 0.4] })).toEqual({ kind: 'fill', centerX: expect.closeTo(0.3) });
  });
  it('follows the export through every layout', () => {
    expect(previewScene({ ...base, landscape: true, letterboxed: true })).toEqual({ kind: 'whole' });
    expect(previewScene({ ...base, cropBox: { x: 0.1, y: 0, width: 0.5, height: 1 } })).toEqual({ kind: 'box', x: 0.1, y: 0, width: 0.5, height: 1 });
    expect(previewScene({ ...base, facecam: { x: 10, y: 20, width: 300, height: 200 }, pip: true })).toEqual({ kind: 'facecam', pip: true, x: 10, y: 20, width: 300, height: 200 });
    expect(previewScene({ ...base, split: true, faces: [0.8, 0.2] })).toEqual({ kind: 'split', faces: [0.2, 0.8] });
    expect(previewScene({ ...base, letterboxed: true, wideScale: 1.2, people: null })).toEqual({ kind: 'wide', scale: 1.2, focusX: 0.5 });
  });
  it('knows which looks keep their framing under the solo name', () => {
    expect(soloFraming(DEFAULT_EDITING_STYLE_SPEC)).toBe(false);
    expect(soloFraming(null)).toBe(false);
    expect(soloFraming({ motion: { sourceStory: true }, templates: { studio: 'RED' } } as unknown as EditingStyleSpec)).toBe(true);
  });
});
