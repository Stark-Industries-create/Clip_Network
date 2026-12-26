import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  pipFilterParts, renderVerticalShortWithSfx, speakerTrackingFilterParts, trackingCenterExpr, twoSpeakerFilterParts,
} from '@clip-network/clip-engine';
import { LayoutModeSchema } from '@clip-network/shared';
import { parseSpeakerFraming, placeCaptionsAtSeam } from '../engines/editing/render-clip.js';

/** Evaluates the FFmpeg expression subset trackingCenterExpr uses, for a given t. */
function evaluate(expr: string, t: number): number {
  const js = expr
    .replace(/\bt\b/g, String(t))
    .replace(/if\(/g, 'iff(')
    .replace(/between\(/g, 'btw(')
    .replace(/(^|[^a-z])lt\(/g, '$1lst(')
    .replace(/clip\(/g, 'clp(');
  const iff = (c: number, a: number, b: number) => (c ? a : b);
  const btw = (x: number, lo: number, hi: number) => (x >= lo && x <= hi ? 1 : 0);
  const clp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
  const lst = (a: number, b: number) => (a < b ? 1 : 0);
  return new Function('iff', 'btw', 'clp', 'lst', `return ${js};`)(iff, btw, clp, lst) as number;
}

const hasFfmpeg = (() => {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

describe('Layouts', () => {
  it('accepts the new layouts', () => {
    expect(LayoutModeSchema.parse('PIP_FACECAM')).toBe('PIP_FACECAM');
    expect(LayoutModeSchema.parse('TWO_SPEAKER_SPLIT')).toBe('TWO_SPEAKER_SPLIT');
  });

  it('glides between back-to-back close-ups and holds otherwise', () => {
    const expr = trackingCenterExpr([
      { start: 0, end: 3, center: 0.3 },
      { start: 3, end: 6, center: 0.7 },
      { start: 8, end: 10, center: 0.5 },
    ]);
    expect(evaluate(expr, 1)).toBeCloseTo(0.3);
    // Glide starts at the previous face, ends at the new one, and passes the middle halfway.
    expect(evaluate(expr, 3.0001)).toBeCloseTo(0.3, 2);
    expect(evaluate(expr, 3.2)).toBeCloseTo(0.5, 2);
    expect(evaluate(expr, 3.4)).toBeCloseTo(0.7);
    expect(evaluate(expr, 5)).toBeCloseTo(0.7);
    // After a wide shot gap there is no glide: the shot opens on its face.
    expect(evaluate(expr, 8.05)).toBeCloseTo(0.5);
    expect(evaluate(expr, 7)).toBe(0.5);
    expect(trackingCenterExpr([])).toBe('0.5');
  });

  it('follows a face that moves during a close-up, and glides into a moving shot', () => {
    const walking = { start: 0, end: 4, center: 0.3, path: [[0, 0.3], [1, 0.35], [2, 0.45], [4, 0.5]] as [number, number][] };
    const expr = trackingCenterExpr([walking, { start: 4, end: 8, center: 0.7 }]);
    expect(evaluate(expr, 0)).toBeCloseTo(0.3);
    expect(evaluate(expr, 0.5)).toBeCloseTo(0.325);
    expect(evaluate(expr, 1.5)).toBeCloseTo(0.4);
    expect(evaluate(expr, 3)).toBeCloseTo(0.475);
    // The next shot glides from where the walking face ended (0.5), not from the shot's first centre.
    expect(evaluate(expr, 4.0001)).toBeCloseTo(0.5, 2);
    expect(evaluate(expr, 4.4)).toBeCloseTo(0.7);
    // Into a moving shot: the glide ends on the moving target.
    const into = trackingCenterExpr([{ start: 0, end: 2, center: 0.2 }, { start: 2, end: 6, center: 0.6, path: [[2, 0.6], [6, 0.8]] }]);
    expect(evaluate(into, 2.0001)).toBeCloseTo(0.2, 2);
    expect(evaluate(into, 2.4)).toBeCloseTo(0.62, 2);
    expect(evaluate(into, 5)).toBeCloseTo(0.75);
    // Long paths are thinned so the expression stays short.
    const long = Array.from({ length: 200 }, (_, i) => [i * 0.05, 0.4 + (i % 2) * 0.01] as [number, number]);
    expect((trackingCenterExpr([{ start: 0, end: 10, center: 0.4, path: long }]).match(/if\(lt/g) ?? []).length).toBeLessThanOrEqual(40);
    // Bad follow points from the script are dropped; good ones are kept.
    const parsed = parseSpeakerFraming(JSON.stringify({ faces: [], shots: [
      { start: 0, end: 3, center: 0.4, path: [[0, 0.4], [3, 0.5]] },
      { start: 3, end: 6, center: 0.6, path: [[3, 0.6], [2, 0.7]] },
      { start: 6, end: 9, center: 0.6, path: [[6, 'x'], [9, 1.4]] },
    ] }));
    expect(parsed.shots.map((shot) => shot.path ?? null)).toEqual([[[0, 0.4], [3, 0.5]], null, null]);
  });

  it('builds the picture-in-picture, split and tracking graphs', () => {
    const pip = pipFilterParts('vc', { x: 1400, y: 700, width: 480, height: 360 }, 'vframed').join(';');
    // The whole scene is kept (fitted, never cropped to fill) and the facecam box sits in the band above it.
    expect(pip).toContain('force_original_aspect_ratio=decrease:force_divisible_by=2');
    expect(pip).toContain('pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,crop=480:360:1400:700');
    expect(pip).toMatch(/overlay=\(W-w\)\/2:\(656-h\)\/2,setsar=1\[vframed\]$/);
    // Only the blurred backdrop is cropped to fill the frame; the scene itself never is.
    expect(pip.split(';').filter((part) => part.includes('force_original_aspect_ratio=increase'))).toEqual([expect.stringMatching(/^\[pip_backdrop\]/)]);
    // A square frame has a short band: the box shrinks to fit it.
    expect(pipFilterParts('vc', { x: 0, y: 0, width: 480, height: 360 }, 'v', { width: 1080, height: 1080 }).join(';'))
      .toContain('overlay=(W-w)/2:(236-h)/2');
    // Faces are put left on top whatever order they arrive in.
    const split = twoSpeakerFilterParts('vc', [0.72, 0.28], 'vframed');
    expect(split[1]).toContain('iw*0.28-ow/2');
    expect(split[2]).toContain('iw*0.72-ow/2');
    expect(split.at(-1)).toContain('vstack=inputs=2');
    const tracking = speakerTrackingFilterParts('vc', [{ start: 1, end: 4, center: 0.4 }], 'vframed');
    expect(tracking.at(-1)).toBe("[wide][portrait]overlay=enable='between(t,1,4)'[vframed]");
    expect(speakerTrackingFilterParts('vc', [], 'vframed').at(-1)).toMatch(/\[vframed\]$/);
  });

  it('reads both framing script answers and rejects bad faces', () => {
    expect(parseSpeakerFraming('[{"start":0,"end":2,"center":0.4}]')).toEqual({ shots: [{ start: 0, end: 2, center: 0.4 }], faces: [] });
    expect(parseSpeakerFraming('{"shots":[],"faces":[0.3,0.7]}')).toEqual({ shots: [], faces: [0.3, 0.7] });
    expect(parseSpeakerFraming('{"shots":[],"faces":[0.3]}').faces).toEqual([]);
    expect(parseSpeakerFraming('{"shots":[],"faces":[0.3,7]}').faces).toEqual([]);
  });

  it('puts split captions on the seam between the faces', () => {
    const ass = 'Format: x\nDialogue: 0,0:00:00.00,0:00:02.00,ClipCaption,,0,0,0,,HELLO';
    expect(placeCaptionsAtSeam(ass)).toContain('Dialogue: 0,0:00:00.00,0:00:02.00,ClipCaption,,0,0,880,,HELLO');
    // Over a facecam panel the caption sits higher than the panel, middle-aligned ones too.
    expect(placeCaptionsAtSeam(ass, undefined, { marginV: 760, realign: true })).toContain(',0,0,760,,{\\an2}HELLO');
  });

  describe.skipIf(!hasFfmpeg)('renders with FFmpeg', () => {
    const directory = mkdtempSync(join(tmpdir(), 'clip-network-layouts-'));
    const source = join(directory, 'source.mp4');
    afterAll(() => rmSync(directory, { recursive: true, force: true }));

    it.each([
      ['PIP_FACECAM', { facecamCrop: { x: 1400, y: 700, width: 480, height: 360 } }],
      ['TWO_SPEAKER_SPLIT', { speakerFaces: [0.3, 0.7] }],
      ['SPLIT_FACECAM_BOTTOM', { speakerShots: [{ start: 0.5, end: 1.5, center: 0.3 }, { start: 1.5, end: 3, center: 0.7 }] }],
    ] as const)('renders %s at 1080x1920', async (layout, extra) => {
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=3',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', source]);
      const output = join(directory, `${layout}.mp4`);
      const result = await renderVerticalShortWithSfx({
        sourceVideoPath: source, outputMp4Path: output, segments: [{ startSec: 0, endSec: 3 }],
        cues: [{ startSec: 0.2, endSec: 2.5, text: 'Two people talking here' }],
        layout, captionStyle: 'HIGH_ENERGY', enableSfx: false, ...extra,
      });
      expect(result.durationSec).toBeCloseTo(3, 0);
    }, 120_000);

    it('keeps the length and the sync of a source whose picture starts after the cut', async () => {
      // As cut from a Twitch recording: the sound starts at 0, the first picture 1.6 s later.
      const late = join(directory, 'late.mp4');
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:size=640x360:rate=60:duration=1.4',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5', '-f', 'lavfi', '-i', 'color=blue:size=640x360:rate=60:duration=2',
        '-filter_complex', '[0:v][2:v]concat=n=2:v=1,setpts=PTS+1.6/TB[v]', '-map', '[v]', '-map', '1:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', late]);
      const output = join(directory, 'late-out.mp4');
      const result = await renderVerticalShortWithSfx({
        sourceVideoPath: late, outputMp4Path: output, segments: [{ startSec: 1.1, endSec: 4.6 }],
        cues: [], layout: 'CENTER_CROP_9_16', captionStyle: 'HIGH_ENERGY', enableSfx: false,
      });
      expect(result.durationSec).toBeCloseTo(3.5, 1);
      // Blue comes in at 3 s of the source, so 1.9 s into the clip (1.4 s when counted from the first picture).
      const colourAt = (sec: number) => [...execFileSync('ffmpeg', ['-v', 'error', '-ss', String(sec), '-i', output,
        '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])];
      const [red, , notBlue] = colourAt(1.7);
      expect(red).toBeGreaterThan(notBlue!);
      const [notRed, , blue] = colourAt(2.1);
      expect(blue).toBeGreaterThan(notRed!);
    }, 120_000);

    it('keeps the length of a source whose picture changes once a second', async () => {
      // A still picture or a slow screen share: FFmpeg 5.1 held the last picture until the source's next one.
      const slow = join(directory, 'slow.mp4');
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=1:duration=12',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', slow]);
      const render = (name: string, segments: { startSec: number; endSec: number }[]) => renderVerticalShortWithSfx({
        sourceVideoPath: slow, outputMp4Path: join(directory, name), segments,
        cues: [], layout: 'CENTER_CROP_9_16', captionStyle: 'HIGH_ENERGY', enableSfx: false,
      });
      expect(Math.abs((await render('slow-one.mp4', [{ startSec: 1, endSec: 4.09 }])).durationSec - 3.09)).toBeLessThan(0.1);
      expect(Math.abs((await render('slow-two.mp4', [{ startSec: 1, endSec: 3.09 }, { startSec: 6, endSec: 8.09 }])).durationSec - 4.18)).toBeLessThan(0.1);
    }, 120_000);
  });
});
