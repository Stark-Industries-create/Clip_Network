import { describe, expect, it } from 'vitest';
import { speakerTrackingFilterParts, VERTICAL_FRAME, wideSceneHeight, zoomShotsFilter } from '@clip-network/clip-engine';
import { shotsForFrame } from '@clip-network/shared';
import { closeShotGaps, framedByPicture, parseSpeakerFraming, placeCaptionsOutsideScene, reframeWideScale, REFRAME_WIDE_SCALE, wideFocusX, stickersForScene, WIDE_PICTURE_ZOOM, wideCaptionMarginV, zoomsForScene } from '../engines/editing/render-clip.js';

const talk = { rhythm: 'FAST', contentType: 'CONVERSATION', frame: VERTICAL_FRAME, letterboxed: true, pip: false, people: [0.3, 0.7] as const };
const dialogue = (start: string, end: string, text = 'HELLO') => `Dialogue: 0,${start},${end},Default,,0,0,0,,${text}`;

describe('wide shots in a reframing style', () => {
  it('shows a talk clip\'s wide picture larger, and gameplay in any style, but not picture-in-picture or plain styles', () => {
    expect(reframeWideScale(talk)).toBe(REFRAME_WIDE_SCALE);
    expect(reframeWideScale({ ...talk, contentType: 'GAMEPLAY', rhythm: 'OFF' })).toBe(REFRAME_WIDE_SCALE);
    // A webcam near the edge that was not split off stays in the picture.
    expect(reframeWideScale({ ...talk, contentType: 'GAMEPLAY', people: [0.02, 0.1] })).toBe(REFRAME_WIDE_SCALE);
    expect(reframeWideScale({ ...talk, contentType: 'GAMEPLAY', people: undefined })).toBe(1);
    expect(reframeWideScale({ ...talk, pip: true })).toBe(1);
    expect(reframeWideScale({ ...talk, rhythm: 'OFF' })).toBe(1);
    expect(reframeWideScale({ ...talk, letterboxed: false })).toBe(1);
    expect(reframeWideScale({ ...talk, frame: { width: 1920, height: 1080 } })).toBe(1);
  });

  it('enlarges only as far as keeps every face in, and keeps the whole picture when nobody was looked for', () => {
    // People near both edges (left face from 2% of the width): no room to enlarge.
    expect(reframeWideScale({ ...talk, people: [0.02, 0.95] })).toBe(1);
    // Faces between 10% and 90% plus 5% margins need 90% of the width: 1.11x.
    expect(reframeWideScale({ ...talk, people: [0.1, 0.9] })).toBe(1.11);
    // Framing ran and saw nobody: nothing to cut off.
    expect(reframeWideScale({ ...talk, people: null })).toBe(REFRAME_WIDE_SCALE);
    // No framing at all: the whole picture stays.
    const { people: _people, ...unknown } = talk;
    expect(reframeWideScale(unknown)).toBe(1);
  });

  it('cuts the enlarged picture around the people, as far as the picture allows', () => {
    expect(wideFocusX(1.25, [0.3, 0.7])).toBe(0.5);
    // A group on the left: the cut comes off the right side.
    expect(wideFocusX(1.25, [0.15, 0.7])).toBe(0.125);
    expect(wideFocusX(1.25, [0, 0.3])).toBe(0);
    expect(wideFocusX(1, [0, 0.3])).toBe(0.5);
    expect(speakerTrackingFilterParts('vc', [], 'vframed', VERTICAL_FRAME, 1.25, 0.375)[1]).toContain("crop='min(iw,1080)':ih:'(iw-ow)*0.375':0");
  });

  it('reads where the outermost faces sit from speaker framing', () => {
    expect(parseSpeakerFraming('{"shots":[],"faces":[],"extent":[0.12,0.81]}').extent).toEqual([0.12, 0.81]);
    expect(parseSpeakerFraming('{"shots":[],"faces":[],"extent":null}').extent).toBeNull();
    expect(parseSpeakerFraming('{"shots":[],"faces":[]}')).not.toHaveProperty('extent');
    expect(parseSpeakerFraming('{"shots":[],"faces":[],"extent":[0.8,0.2]}')).not.toHaveProperty('extent');
  });

  it('scales the wide picture past the frame width and cuts its sides', () => {
    const larger = speakerTrackingFilterParts('vc', [], 'vframed', VERTICAL_FRAME, 1.5);
    expect(larger[1]).toContain('scale=1620:1920');
    expect(larger[1]).toContain("crop='min(iw,1080)':ih:'(iw-ow)*0.5':0");
    // Without a scale the whole picture is fit to the width, as before.
    expect(speakerTrackingFilterParts('vc', [], 'vframed')[1]).toContain('scale=1080:1920');
    expect(wideSceneHeight(VERTICAL_FRAME, 1.5)).toBe(912);
  });

  it('puts captions in the band below the larger picture, middle ones too', () => {
    expect(wideCaptionMarginV()).toBe(480);
    expect(wideCaptionMarginV(VERTICAL_FRAME, REFRAME_WIDE_SCALE)).toBe(480);
    const ass = [dialogue('0:00:00.00', '0:00:01.00'), dialogue('0:00:02.00', '0:00:03.00')].join('\n');
    const placed = placeCaptionsOutsideScene(ass, [{ start: 2, end: 3 }], VERTICAL_FRAME, { wideScale: REFRAME_WIDE_SCALE, realign: true }).split('\n');
    expect(placed[0]).toBe('Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,480,,{\\an2}HELLO');
    // A caption during a close-up keeps the style's position.
    expect(placed[1]).toBe(dialogue('0:00:02.00', '0:00:03.00'));
  });

  it('puts captions on the seam while two people are stacked, and keeps full zooms and stickers off them', () => {
    const pair = { start: 0, end: 4, center: 0.3, with: 0.7 };
    const placed = placeCaptionsOutsideScene(dialogue('0:00:01.00', '0:00:02.00'), [pair]);
    expect(placed).toContain(',Default,,0,0,880,,');
    const scene = { letterboxed: true, speakerShots: [pair] };
    expect(stickersForScene([{ atSec: 1, durationSec: 1 }], scene)).toEqual([]);
    expect(zoomsForScene({ zoomShots: [{ startSec: 0, endSec: 2, zoom: 1.2 }], punchIns: [{ startSec: 1, endSec: 2 }] }, scene))
      .toEqual({ zoomShots: [{ startSec: 0, endSec: 2, zoom: WIDE_PICTURE_ZOOM, focusY: 0.5 }], punchIns: [] });
  });

  it('draws stacked pairs beside close-ups, and never glides over a cut in the recording', () => {
    const graph = speakerTrackingFilterParts('in', [{ start: 0, end: 2, center: 0.5 }, { start: 2, end: 5, center: 0.3, with: 0.7, cut: true }], 'out').join(';');
    expect(graph).toContain('split=5[scene][backdrop][focus][pair_top_in][pair_bottom_in]');
    expect(graph).toContain("[followed][pair]overlay=enable='between(t,2,5)'[out]");
    const cut = speakerTrackingFilterParts('in', [{ start: 0, end: 2, center: 0.2 }, { start: 2, end: 5, center: 0.8, cut: true }], 'out').join(';');
    expect(cut).not.toContain('0.4');
    expect(speakerTrackingFilterParts('in', [], 'out').join(';')).toContain('split=2');
  });

  it('stacks two people only on tall frames; a square one crops both when they fit', () => {
    const shots = [{ start: 0, end: 2, center: 0.3, with: 0.7 }, { start: 2, end: 4, center: 0.2, with: 0.9 }, { start: 4, end: 6, center: 0.4 }];
    expect(shotsForFrame(shots, VERTICAL_FRAME)).toEqual(shots);
    expect(shotsForFrame(shots, { width: 1080, height: 1080 })).toEqual([{ start: 0, end: 2, center: 0.5 }, shots[2]]);
  });

  it('reads the second person and the cut from the framing script, and holds a shot over a gap of a few frames', () => {
    const { shots } = parseSpeakerFraming(JSON.stringify({ shots: [{ start: 0, end: 3, center: 0.3, with: 0.7, cut: true }, { start: 3, end: 5, center: 0.3, with: 'x' }], faces: [] }));
    expect(shots[0]).toMatchObject({ with: 0.7, cut: true });
    expect(shots[1]).not.toHaveProperty('with');
    expect(closeShotGaps([{ start: 0, end: 2 }, { start: 2.2, end: 4 }, { start: 5, end: 6 }]))
      .toEqual([{ start: 0, end: 2.2 }, { start: 2.2, end: 4 }, { start: 5, end: 6 }]);
  });

  it('shows stickers only during close-ups when the wide picture sits between bands', () => {
    const stickers = [{ atSec: 0.5, durationSec: 1 }, { atSec: 4, durationSec: 1 }];
    const scene = { letterboxed: true, speakerShots: [{ start: 3.5, end: 6 }] };
    expect(stickersForScene(stickers, scene)).toEqual([{ atSec: 4, durationSec: 1 }]);
    expect(stickersForScene(stickers, { ...scene, letterboxed: false })).toEqual(stickers);
  });

  it('zooms fully only inside close-ups; over the wide picture a tight shot gets a gentle centred zoom', () => {
    const zoomShots = [{ startSec: 0, endSec: 2, zoom: 1.12 }, { startSec: 2, endSec: 4, zoom: 1 }, { startSec: 4, endSec: 6, zoom: 1.12 }];
    const punchIns = [{ startSec: 1, endSec: 1.6 }, { startSec: 4.5, endSec: 5 }];
    const scene = { letterboxed: true, speakerShots: [{ start: 3.98, end: 8 }] };
    const kept = zoomsForScene({ zoomShots, punchIns }, scene);
    expect(kept.zoomShots).toEqual([{ startSec: 0, endSec: 2, zoom: WIDE_PICTURE_ZOOM, focusY: 0.5 }, zoomShots[1], zoomShots[2]]);
    expect(kept.punchIns).toEqual([{ startSec: 4.5, endSec: 5 }]);
    // The render zooms that shot about the frame's middle and the close-up about the faces.
    const filter = zoomShotsFilter(kept.zoomShots)!;
    expect(filter).toContain('ih*(0.42+0.080*gte(it,0)*lt(it,2))');
    expect(filter).toContain('+0.050*gte(it,0)*lt(it,2)');
    // A filled frame has no bands: every zoom stays.
    expect(zoomsForScene({ zoomShots, punchIns }, { ...scene, letterboxed: false })).toEqual({ zoomShots, punchIns });
  });
});

describe('what the picture shows decides the framing', () => {
  const webcam = { x: 0, y: 760, width: 400, height: 284 };
  const split = { contentType: 'CONVERSATION', layout: 'SPLIT_FACECAM_BOTTOM' };

  it('splits a streamer off the game they talk over, though it sounds like a conversation', () => {
    expect(framedByPicture(split, { webcam, people: false })).toEqual({ contentType: 'GAMEPLAY', webcam });
    // A wide retry keeps the whole picture, and a layout without a facecam panel follows the speaker as before.
    expect(framedByPicture({ ...split, framingMode: 'WIDE' }, { webcam })).toEqual({ contentType: 'GAMEPLAY', webcam: undefined });
    expect(framedByPicture({ ...split, layout: 'CENTER_CROP_9_16' }, { webcam })).toEqual({ contentType: 'CONVERSATION', webcam: undefined });
  });

  it('frames a loud vlog like talk, and keeps a game a game', () => {
    const loud = { ...split, contentType: 'GAMEPLAY' };
    expect(framedByPicture(loud, { people: true }).contentType).toBe('CONVERSATION');
    expect(framedByPicture(loud, { people: false }).contentType).toBe('GAMEPLAY');
    expect(framedByPicture(loud, null).contentType).toBe('GAMEPLAY');
    expect(framedByPicture(split, { people: true }).contentType).toBe('CONVERSATION');
  });

  it('reads the webcam and the people from speaker framing, and drops a broken box', () => {
    expect(parseSpeakerFraming(JSON.stringify({ shots: [], faces: [], webcam, people: false }))).toMatchObject({ webcam, people: false });
    expect(parseSpeakerFraming('{"shots":[],"faces":[],"webcam":null,"people":true}')).not.toHaveProperty('webcam');
    expect(parseSpeakerFraming('{"shots":[],"faces":[],"webcam":{"x":-5,"y":0,"width":0,"height":3}}')).not.toHaveProperty('webcam');
  });
});
