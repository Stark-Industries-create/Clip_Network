import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { BUILT_IN_EDITING_STYLES } from '@clip-network/shared';
import {
  measureFrames, measureReference, parseFrameStats, ReferenceClipError, referenceInputOptions, referencePlan, styleFromReference,
  type ReferenceFrame, type ReferenceMeasures,
} from '../engines/editing/reference-style.js';

const still = (t: number, over: Partial<ReferenceFrame> = {}): ReferenceFrame => ({ t, y: 100, sat: 6, u: 125, v: 131, score: 0.3, ...over });
const measures = (over: Partial<ReferenceMeasures>): ReferenceMeasures => ({
  durationSec: 10, cuts: 0, cutsPer10s: 0, flashes: 0, monoShare: 0, saturation: 6, warmth: 5, loudnessLufs: -14, ...over,
});

describe('reference clip measurement', () => {
  it('reads FFmpeg metadata lines into frames', () => {
    const frames = parseFrameStats([
      'frame:0    pts:0       pts_time:0', 'lavfi.scd.score=0.000', 'lavfi.signalstats.YAVG=101.5', 'lavfi.signalstats.UAVG=120',
      'lavfi.signalstats.VAVG=136', 'lavfi.signalstats.SATAVG=7.2',
      'frame:1    pts:512     pts_time:0.033', 'lavfi.scd.score=14.8', 'lavfi.signalstats.YAVG=90',
    ].join('\n'));
    expect(frames).toEqual([
      { t: 0, y: 101.5, sat: 7.2, u: 120, v: 136, score: 0 },
      { t: 0.033, y: 90, sat: 0, u: 128, v: 128, score: 14.8 },
    ]);
  });

  it('counts a jump against the usual change around it as a cut, and steady motion as none', () => {
    const frames = Array.from({ length: 300 }, (_, i) => still(i / 30, { score: 0.3 + (i % 3) * 0.2 }));
    expect(measureFrames(frames, 10, null).cuts).toBe(0);
    for (const i of [60, 61, 150, 240]) frames[i] = { ...frames[i]!, score: i === 61 ? 9 : 12 };
    // 60 and 61 are one cut (0.5 s apart at least), so three in all.
    expect(measureFrames(frames, 10, null)).toMatchObject({ cuts: 3, cutsPer10s: 3 });
  });

  it('finds one- and two-frame white flashes but not a scene that stays bright', () => {
    const frames = Array.from({ length: 90 }, (_, i) => still(i / 30));
    frames[20] = { ...frames[20]!, y: 240 };
    frames[50] = { ...frames[50]!, y: 235 };
    frames[51] = { ...frames[51]!, y: 230 };
    for (let i = 70; i < 90; i++) frames[i] = { ...frames[i]!, y: 230 };
    expect(measureFrames(frames, 3, null).flashes).toBe(2);
  });

  it('measures how much is black and white and the colour of the rest', () => {
    const frames = [...Array.from({ length: 30 }, (_, i) => still(i / 30, { sat: 0.2, u: 128, v: 128 })),
      ...Array.from({ length: 70 }, (_, i) => still((30 + i) / 30, { sat: 12, u: 120, v: 136 }))];
    expect(measureFrames(frames, 3.3, -14)).toMatchObject({ monoShare: 0.3, saturation: 12, warmth: 16, loudnessLufs: -14 });
  });
});

describe('style from a reference', () => {
  it('maps the pace of cuts onto punch-ins, never inventing captions', () => {
    expect(styleFromReference(measures({ cutsPer10s: 9 })).patch.motion).toMatchObject({ punchIns: 4, zoomRhythm: 'FAST', removePauses: true });
    expect(styleFromReference(measures({ cutsPer10s: 4.2 })).patch.motion).toMatchObject({ punchIns: 3, zoomRhythm: 'FAST' });
    expect(styleFromReference(measures({ cutsPer10s: 2.5 })).patch.motion).toMatchObject({ punchIns: 2, zoomRhythm: 'STEADY' });
    expect(styleFromReference(measures({ cutsPer10s: 1 })).patch.motion).toMatchObject({ punchIns: 1 });
    expect(styleFromReference(measures({ cutsPer10s: 0 })).patch.motion).toMatchObject({ punchIns: 0, zoomRhythm: 'OFF' });
    expect(styleFromReference(measures({ cutsPer10s: 9 })).patch).not.toHaveProperty('captions');
  });

  it('maps flashes, black and white and colour onto the matching settings', () => {
    expect(styleFromReference(measures({ flashes: 2 })).patch.motion?.transition).toBe('FLASH');
    expect(styleFromReference(measures({ monoShare: 0.95, saturation: 0 })).patch.color).toMatchObject({ profile: 'MONO', lut: null });
    const part = styleFromReference(measures({ monoShare: 0.3 }));
    expect(part.patch.motion?.monoPunchIns).toBe(true);
    // Calibrated on graded copies of one ungraded source (see docs/research/opusclip-producer-styles-2026-12.md).
    expect(styleFromReference(measures({ saturation: 11.4, warmth: 13.9 })).patch.color?.profile).toBe('WARM');
    expect(styleFromReference(measures({ saturation: 9.7, warmth: -1.5 })).patch.color?.profile).toBe('COOL');
    expect(styleFromReference(measures({ saturation: 11.1, warmth: 9.9 })).patch.color?.profile).toBe('VIVID');
    expect(styleFromReference(measures({ saturation: 3.1, warmth: 2.4 })).patch.color?.profile).toBe('FILM');
    const natural = styleFromReference(measures({ saturation: 6.1, warmth: 5.6 }));
    expect(natural.patch.color).toBeUndefined();
    expect(natural.changes).toContain('Natural colour: grade kept');
  });

  it('keeps the base style for everything it cannot measure and says so', () => {
    const base = BUILT_IN_EDITING_STYLES.find((style) => style.id.endsWith('editorial-italic'))!.spec;
    const plan = referencePlan(base, measures({ cutsPer10s: 5, flashes: 1 }));
    expect(plan.spec.captions).toEqual(base.captions);
    expect(plan.spec.audio).toEqual(base.audio);
    expect(plan.spec.motion).toMatchObject({ punchIns: 3, transition: 'FLASH' });
    expect(plan.notMeasured).toMatch(/Captions.*not read/);
  });

  it('lets FFmpeg read only video containers, over the one expected protocol', () => {
    expect(referenceInputOptions('/tmp/a.mp4')).toEqual(['-protocol_whitelist', 'file', '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm']);
    expect(referenceInputOptions('http://minio:9000/b/k?X-Amz-Signature=1')[1]).toBe('http,https,tcp,tls');
  });
});

let hasFfmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }

describe.skipIf(!hasFfmpeg)('measuring a real file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reference-style-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('finds the cuts, the flash and the black-and-white part of a synthetic clip', async () => {
    const file = join(dir, 'reference.mp4');
    // Colour bars, a white frame, a fractal, then grey bars: two cuts, one flash, about a third black and white.
    execFileSync('ffmpeg', ['-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=4', '-f', 'lavfi', '-i', 'color=c=white:s=320x180:r=30:d=0.034',
      '-f', 'lavfi', '-i', 'mandelbrot=s=320x180:r=30,trim=duration=4', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=30:d=4,hue=s=0',
      '-filter_complex', '[0][1][2][3]concat=n=4:v=1:a=0,format=yuv420p', file]);
    const m = await measureReference(file);
    expect(m.durationSec).toBeCloseTo(12, 0);
    expect(m.cuts).toBeGreaterThanOrEqual(2);
    expect(m.cuts).toBeLessThanOrEqual(3);
    expect(m.flashes).toBe(1);
    expect(m.monoShare).toBeGreaterThan(0.25);
    expect(m.monoShare).toBeLessThan(0.45);
    expect(m.loudnessLufs).toBeNull();
  }, 60_000);

  it('refuses a playlist dressed up as a video', async () => {
    const file = join(dir, 'playlist.mp4');
    writeFileSync(file, `#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nfile:${join(dir, 'reference.mp4')}\n#EXT-X-ENDLIST\n`);
    await expect(measureReference(file)).rejects.toBeInstanceOf(ReferenceClipError);
  });
});
