import { describe, expect, it } from 'vitest';
import { DEFAULT_EDITING_STYLE_SPEC } from '@clip-network/shared';
import { finishedToClipSec, mergeCuts, planCheckFixes, type EditCheck } from '@clip-network/clip-engine';

const flagged = (id: EditCheck['id'], value: number, atSec?: number): EditCheck =>
  ({ id, ok: false, detail: '', value, ...(atSec !== undefined ? { atSec } : {}) });
const base = {
  clipDurationSec: 30, finishedDurationSec: 30, parts: null, transitionSec: 0, cuts: [],
  style: structuredClone(DEFAULT_EDITING_STYLE_SPEC), gameplay: false,
};

describe('planCheckFixes', () => {
  it('cuts a slow start to just before the first word and a long tail to just after the last', () => {
    const plan = planCheckFixes({ ...base, checks: [flagged('HOOK', 2.4, 0), flagged('ENDING', 5, 25)] });
    expect(plan.edits.cuts).toEqual([{ startSec: 0, endSec: 2.25 }, { startSec: 25.6, endSec: 30 }]);
    expect(plan.fixes.map((fix) => fix.id)).toEqual(['HOOK', 'ENDING']);
    expect(plan.edits.style).toBeUndefined();
  });

  it('maps finished times through the parts already removed, keeping earlier cuts', () => {
    // Parts kept: 0-10 and 14-30 (a 4 s pause cut at 10); the finished tail starts at 22, which is clip 26.
    const plan = planCheckFixes({
      ...base, finishedDurationSec: 26, parts: [{ startSec: 0, endSec: 10 }, { startSec: 14, endSec: 30 }],
      cuts: [{ startSec: 10, endSec: 14 }], checks: [flagged('ENDING', 4, 21.4)],
    });
    expect(plan.edits.cuts).toEqual([{ startSec: 10, endSec: 14 }, { startSec: 26, endSec: 30 }]);
    expect(finishedToClipSec(12, [{ startSec: 0, endSec: 10 }, { startSec: 14, endSec: 30 }], 0)).toBe(16);
  });

  it('turns on reframing for a still picture and shortens crowded captions in a copy of the style', () => {
    const style = structuredClone(DEFAULT_EDITING_STYLE_SPEC);
    style.motion.zoomRhythm = 'OFF';
    style.captions.wordsPerLine = 5;
    style.captions.lines = 2;
    const plan = planCheckFixes({ ...base, style, checks: [flagged('VISUAL_CHANGE', 14, 3), flagged('CAPTION_PACE', 10)] });
    expect(plan.edits.style?.motion.zoomRhythm).toBe('STEADY');
    expect(plan.edits.style?.captions.wordsPerLine).toBe(2);
    expect(style.motion.zoomRhythm).toBe('OFF');
    expect(plan.edits.cuts).toBeUndefined();
  });

  it('leaves to a person what an edit cannot fix, and says why', () => {
    const plan = planCheckFixes({
      ...base, style: null,
      checks: [flagged('FRAMING', 20), flagged('VISUAL_CHANGE', 12, 0), flagged('DEAD_PICTURE', 2, 5), flagged('LOUDNESS', -20)],
    });
    expect(plan.fixes).toEqual([]);
    expect(plan.edits).toEqual({});
    expect(plan.skipped.map((skip) => skip.id)).toEqual(['FRAMING', 'VISUAL_CHANGE', 'DEAD_PICTURE', 'LOUDNESS']);
  });

  it('never cuts a clip below the shortest length, and skips gameplay reframing', () => {
    const plan = planCheckFixes({
      ...base, clipDurationSec: 5, finishedDurationSec: 5, gameplay: true,
      checks: [flagged('HOOK', 1.5, 0), flagged('ENDING', 3.4, 1.6), flagged('VISUAL_CHANGE', 7, 0)],
    });
    expect(plan.fixes.map((fix) => fix.id)).toEqual(['HOOK']);
    expect(plan.skipped.map((skip) => skip.id)).toEqual(['ENDING', 'VISUAL_CHANGE']);
  });

  it('joins overlapping cuts', () => {
    expect(mergeCuts([{ startSec: 5, endSec: 8 }, { startSec: 0, endSec: 2 }, { startSec: 7, endSec: 9 }]))
      .toEqual([{ startSec: 0, endSec: 2 }, { startSec: 5, endSec: 9 }]);
  });
});
