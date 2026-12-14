import { describe, expect, it } from 'vitest';
import { VERTICAL_FRAME } from '@clip-network/clip-engine';
import { reframeFillsFrame } from '../engines/editing/render-clip.js';

const talk = { rhythm: 'FAST', contentType: 'CONVERSATION', frame: VERTICAL_FRAME, framedOtherwise: false };

describe('reframeFillsFrame', () => {
  it('fills the vertical frame for a talk or IRL clip in a reframing style, even after a wide retry', () => {
    // The live case: a street clip on the facecam layout with no facecam, retried wide, made in Viral pace.
    expect(reframeFillsFrame(talk)).toBe(true);
    expect(reframeFillsFrame({ ...talk, rhythm: 'STEADY' })).toBe(true);
  });

  it('keeps the whole picture for gameplay, styles without a rhythm and landscape frames', () => {
    expect(reframeFillsFrame({ ...talk, contentType: 'GAMEPLAY' })).toBe(false);
    expect(reframeFillsFrame({ ...talk, rhythm: 'OFF' })).toBe(false);
    expect(reframeFillsFrame({ ...talk, rhythm: undefined })).toBe(false);
    expect(reframeFillsFrame({ ...talk, frame: { width: 1920, height: 1080 } })).toBe(false);
  });

  it('leaves framing a person, a facecam or the speakers already decided alone', () => {
    expect(reframeFillsFrame({ ...talk, framedOtherwise: true })).toBe(false);
  });
});
