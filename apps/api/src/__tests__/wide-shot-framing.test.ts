import { describe, expect, it } from 'vitest';
import { speakerTrackingFilterParts, VERTICAL_FRAME, wideSceneHeight } from '@clip-network/clip-engine';
import { placeCaptionsOutsideScene, reframeWideScale, REFRAME_WIDE_SCALE, stickersForScene, wideCaptionMarginV } from '../engines/editing/render-clip.js';

const talk = { rhythm: 'FAST', contentType: 'CONVERSATION', frame: VERTICAL_FRAME, letterboxed: true, pip: false };
const dialogue = (start: string, end: string, text = 'HELLO') => `Dialogue: 0,${start},${end},Default,,0,0,0,,${text}`;

describe('wide shots in a reframing style', () => {
  it('shows a talk clip\'s wide picture larger, but not gameplay, picture-in-picture or plain styles', () => {
    expect(reframeWideScale(talk)).toBe(REFRAME_WIDE_SCALE);
    expect(reframeWideScale({ ...talk, contentType: 'GAMEPLAY' })).toBe(1);
    expect(reframeWideScale({ ...talk, pip: true })).toBe(1);
    expect(reframeWideScale({ ...talk, rhythm: 'OFF' })).toBe(1);
    expect(reframeWideScale({ ...talk, letterboxed: false })).toBe(1);
    expect(reframeWideScale({ ...talk, frame: { width: 1920, height: 1080 } })).toBe(1);
  });

  it('scales the wide picture past the frame width and cuts its sides', () => {
    const larger = speakerTrackingFilterParts('vc', [], 'vframed', VERTICAL_FRAME, 1.5);
    expect(larger[1]).toContain('scale=1620:1920');
    expect(larger[1]).toContain("crop='min(iw,1080)':ih");
    // Without a scale the whole picture is fit to the width, as before.
    expect(speakerTrackingFilterParts('vc', [], 'vframed')[1]).toContain('scale=1080:1920');
    expect(wideSceneHeight(VERTICAL_FRAME, 1.5)).toBe(912);
  });

  it('puts captions in the band below the larger picture, middle ones too', () => {
    expect(wideCaptionMarginV()).toBe(420);
    expect(wideCaptionMarginV(VERTICAL_FRAME, REFRAME_WIDE_SCALE)).toBe(344);
    const ass = [dialogue('0:00:00.00', '0:00:01.00'), dialogue('0:00:02.00', '0:00:03.00')].join('\n');
    const placed = placeCaptionsOutsideScene(ass, [{ start: 2, end: 3 }], VERTICAL_FRAME, { wideScale: REFRAME_WIDE_SCALE, realign: true }).split('\n');
    expect(placed[0]).toBe('Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,344,,{\\an2}HELLO');
    // A caption during a close-up keeps the style's position.
    expect(placed[1]).toBe(dialogue('0:00:02.00', '0:00:03.00'));
  });

  it('shows stickers only during close-ups when the wide picture sits between bands', () => {
    const stickers = [{ atSec: 0.5, durationSec: 1 }, { atSec: 4, durationSec: 1 }];
    const scene = { letterboxed: true, speakerShots: [{ start: 3.5, end: 6 }] };
    expect(stickersForScene(stickers, scene)).toEqual([{ atSec: 4, durationSec: 1 }]);
    expect(stickersForScene(stickers, { ...scene, letterboxed: false })).toEqual(stickers);
  });
});
