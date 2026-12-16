import { describe, expect, it } from 'vitest';
import { CropBoxSchema } from '@clip-network/shared';
import { VERTICAL_FRAME } from '@clip-network/clip-engine';
import { steadyPeopleCrop, wideRetryCrops } from '../engines/editing/render-clip.js';
import { failureSummary } from '../engines/editing/render-failures.js';

const talk = { framingMode: 'WIDE', automationSourceKey: 'live:abc', contentType: 'CONVERSATION' };
const vertical = { framedOtherwise: false, frame: VERTICAL_FRAME };

describe('wide retry of a talk clip', () => {
  it('keeps a steady crop for an automatic talk or IRL clip whose first render failed', () => {
    expect(wideRetryCrops(talk, vertical)).toBe(true);
    // Gameplay keeps its whole picture, a normal render follows speakers, and a manual clip keeps its framing.
    expect(wideRetryCrops({ ...talk, contentType: 'GAMEPLAY' }, vertical)).toBe(false);
    expect(wideRetryCrops({ ...talk, framingMode: 'AUTO' }, vertical)).toBe(false);
    expect(wideRetryCrops({ ...talk, automationSourceKey: null }, vertical)).toBe(false);
    expect(wideRetryCrops(talk, { ...vertical, framedOtherwise: true })).toBe(false);
    expect(wideRetryCrops(talk, { ...vertical, frame: { width: 1920, height: 1080 } })).toBe(false);
  });

  it('centres the crop on the people, inside the picture, at the frame\'s shape', () => {
    // 16:9 recording into 9:16: the crop is 0.316 of the width and the full height.
    const left = steadyPeopleCrop([0.1, 0.3], 16 / 9);
    expect(left).toEqual({ x: 0.042, y: 0, width: 0.316, height: 1 });
    expect(steadyPeopleCrop([0.85, 0.99], 16 / 9).x).toBe(0.684);
    expect(steadyPeopleCrop(null, 16 / 9).x).toBe(0.342);
    expect(steadyPeopleCrop(undefined, 0).width).toBe(0.316);
    // A recording narrower than the frame keeps its whole width.
    expect(steadyPeopleCrop([0.2, 0.4], 9 / 16)).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    for (const crop of [left, steadyPeopleCrop([0.4, 0.6], 4 / 3), steadyPeopleCrop(null, 21 / 9)]) {
      expect(CropBoxSchema.safeParse(crop).success).toBe(true);
    }
  });

  it('keeps one line on why the first attempt failed, without the worker\'s file paths', () => {
    const ffmpeg = Object.assign(new Error('Command failed: ffmpeg -i /tmp/clip-render-abc/source.mp4 -filter_complex ...\nError while filtering'), { killed: true, signal: 'SIGTERM' });
    expect(failureSummary(ffmpeg)).toBe('ffmpeg: Error while filtering (stopped: took too long)');
    expect(failureSummary(new TypeError('x is undefined'))).toBe('TypeError: x is undefined');
    expect(failureSummary('a'.repeat(300))).toHaveLength(160);
  });
});
