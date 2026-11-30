import { describe, expect, it } from 'vitest';
import { coverFilter, speakerTrackingFilterParts, VERTICAL_FRAME } from '@clip-network/clip-engine';

/**
 * Render cost: the expensive part of a render is the filter graph, not the encoder (x264 veryfast and superfast
 * took the same 22 s). Cropping in the recording's own pixels before scaling, and dropping to 30 fps right after
 * the cut, took a 35 s clip from a 60 fps Twitch recording from 150 to 94 CPU seconds with the same picture
 * (SSIM 0.9987 against the old graph; 921 of 1047 frames identical).
 */
describe('Render filters crop before they scale', () => {
  it('covers the frame by cropping to its shape first', () => {
    const filter = coverFilter(VERTICAL_FRAME);
    expect(filter.indexOf('crop=')).toBeLessThan(filter.indexOf('scale='));
    expect(filter).toBe("crop='min(iw,ih*1080/1920)':'min(ih,iw*1920/1080)',scale=1080:1920:flags=lanczos");
  });

  it('cuts the speaker close-up out of the recording before scaling it, not after scaling the whole picture', () => {
    const parts = speakerTrackingFilterParts('vc', [{ start: 31, end: 34, center: 0.14 }], 'vframed');
    const focus = parts.find((part) => part.startsWith('[focus]'))!;
    expect(focus.indexOf('crop=')).toBeLessThan(focus.indexOf('scale='));
    expect(focus).not.toContain('force_original_aspect_ratio=increase');
    expect(parts.at(-1)).toContain("enable='between(t,31,34)'");
  });
});
