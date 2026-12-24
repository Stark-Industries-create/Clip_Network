import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildStyledAss, buildTemplateAss, colorFilter, punchInFilter, refitAss, renderVerticalShortWithSfx, stillSegments, type RenderVerticalClipOptions,
} from '@clip-network/clip-engine';
import { captionFrame, placeStickers, textsOnTimeline, wideCaptionMarginV } from '../engines/editing/render-clip.js';
import { DEFAULT_EDITING_STYLE_SPEC, frameSizeOf, type OutputFormat } from '@clip-network/shared';
import { editorFrameKey, frameNumber } from '../engines/editing/editor-frames.js';


let hasFfmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }

/** Peak signal-to-noise ratio of two images in dB (higher is closer; identical pictures give "inf"). */
function psnr(directory: string, a: string, b: string) {
  const { stderr } = spawnSync('ffmpeg', ['-hide_banner', '-i', a, '-i', b, '-lavfi', 'psnr', '-f', 'null', '-'], { cwd: directory, encoding: 'utf8' });
  const value = /average:(inf|[\d.]+)/.exec(stderr)?.[1];
  return value === 'inf' ? Infinity : Number(value);
}

describe('Editor exact frames', () => {
  it('round a time to one of the export frames, inside the clip', () => {
    expect(frameNumber(1.2, 10)).toBe(36);
    expect(frameNumber(-3, 10)).toBe(0);
    expect(frameNumber(99, 10)).toBe(299);
    const clip = { id: 'c1', currentVersion: 2, updatedAt: new Date(1_700_000_000_000) };
    expect(editorFrameKey(clip, 36)).toBe('c1:2:1700000000000:36');
    // Any change to the clip makes new frames.
    expect(editorFrameKey({ ...clip, updatedAt: new Date(1_700_000_000_001) }, 36)).not.toBe(editorFrameKey(clip, 36));
  });

  it('decode only the parts around a still, keeping their place on the finished timeline', () => {
    const parts = [{ startSec: 10, endSec: 14 }, { startSec: 20, endSec: 30 }];
    // In the second part (finished 4 to 14 s): the first part is left out and the second starts 1 s before.
    expect(stillSegments(parts, 9, 0)).toEqual({ segments: [{ startSec: 1, endSec: 7 }], inputSeekSec: 23, startPtsSec: 8 });
    // Early in the clip: nothing to skip but the run-up.
    expect(stillSegments(parts, 0.5, 0).startPtsSec).toBe(0);
    // With a transition the part before a join is kept whole.
    expect(stillSegments(parts, 3.6, 0.5)).toMatchObject({ startPtsSec: 0, segments: [{ startSec: 1, endSec: 5 }, { startSec: 11, endSec: 21 }] });
  });

  it.skipIf(!hasFfmpeg)('make the same picture as the exported video at that time, from only the parts around it', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'clip-network-frame-test-'));
    try {
      const source = join(directory, 'source.mp4');
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=7',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=7', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', source]);
      // Captions lit word by word and a progress bar: time matters on every level.
      const base: RenderVerticalClipOptions = {
        sourceVideoPath: source, outputMp4Path: join(directory, 'export.mp4'),
        segments: [{ startSec: 0.2, endSec: 1.8 }, { startSec: 2.2, endSec: 4.9 }, { startSec: 5.2, endSec: 6.8 }],
        cues: [], layout: 'CENTER_CROP_9_16', captionStyle: 'HIGH_ENERGY', enableSfx: false,
        assScript: buildStyledAss([{ startSec: 0.3, endSec: 4.6, text: 'every word lights up in turn', words: [
          { startSec: 0.3, endSec: 0.8, text: 'every' }, { startSec: 0.8, endSec: 1.3, text: 'word' }, { startSec: 1.3, endSec: 1.8, text: 'lights' },
          { startSec: 1.8, endSec: 2.6, text: 'up' }, { startSec: 2.6, endSec: 3.4, text: 'in' }, { startSec: 3.4, endSec: 4.6, text: 'turn' },
        ] }], DEFAULT_EDITING_STYLE_SPEC.captions),
        progressBar: { position: 'BOTTOM', color: '#FFD400', durationSec: 5.5 },
        // A speaker close-up, a zoom punch-in (zoompan renumbers frames from zero) and a colour change.
        speakerShots: [{ start: 2.5, end: 4, center: 0.3 }],
        videoFilter: [colorFilter({ profile: 'VIVID', intensity: 50 }), punchInFilter([{ startSec: 2.9, endSec: 3.6 }], 118)].join(','),
      };
      // Straight cuts, then parts joined with a crossfade.
      for (const options of [base, { ...base, transition: { xfade: 'fade', durationSec: 0.3 } }]) {
        await renderVerticalShortWithSfx(options);
        // In the first part, during a join, in the middle part with the first left out (inside the punch-in), and in the last part.
        for (const at of [0.5, 1.4, 3.1, 3.8, 5.2]) {
          await renderVerticalShortWithSfx({ ...options, still: { atSec: at, file: 'still.jpg' } });
          execFileSync('ffmpeg', ['-y', '-v', 'error', '-ss', String(at), '-i', 'export.mp4', '-frames:v', '1', 'video.png'], { cwd: directory });
          execFileSync('ffmpeg', ['-y', '-v', 'error', '-ss', String(at - 0.5), '-i', 'export.mp4', '-frames:v', '1', 'earlier.png'], { cwd: directory });
          const same = psnr(directory, 'still.jpg', 'video.png');
          const other = psnr(directory, 'still.jpg', 'earlier.png');
          // Only compression separates the still from the video's frame; a frame half a second off is far further.
          expect({ at, transition: !!options.transition, same: Math.min(same, 99) }).toEqual({ at, transition: !!options.transition, same: expect.toSatisfy((db: number) => db > 32) });
          expect(same - other).toBeGreaterThan(8);
        }
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 120_000);

  it('place captions, stickers and graphics for each shape', () => {
    const square = frameSizeOf('SQUARE_1_1');
    const landscape = frameSizeOf('LANDSCAPE_16_9');
    // Unknown or absent formats are the 9:16 frame.
    expect(frameSizeOf(undefined)).toEqual({ width: 1080, height: 1920 });
    // Under the letterboxed scene: 480 on 9:16 (above the Shorts title), in the band below the scene on the others, never off the frame.
    expect(wideCaptionMarginV()).toBe(480);
    expect(wideCaptionMarginV(frameSizeOf('PORTRAIT_4_5'))).toBe(135);
    expect(wideCaptionMarginV(square)).toBe(24);
    // A landscape frame is neither letterboxed nor split.
    expect(captionFrame({ layout: 'TWO_SPEAKER_SPLIT', automationSourceKey: 'k' }, { cropped: false, facecam: false, speakerFaces: 2 }, landscape))
      .toEqual({ split: false, facecamSplit: false, letterboxed: false });
    // Picture-in-picture keeps the whole scene, so its captions go below the scene like the wide framing.
    expect(captionFrame({ layout: 'PIP_FACECAM', automationSourceKey: 'k' }, { cropped: false, facecam: true, speakerFaces: 0 }))
      .toEqual({ split: false, facecamSplit: false, letterboxed: true });
    expect(captionFrame({ layout: 'SPLIT_FACECAM_BOTTOM', automationSourceKey: 'k' }, { cropped: false, facecam: true, speakerFaces: 0 }))
      .toEqual({ split: false, facecamSplit: true, letterboxed: false });
    const ass = buildStyledAss([{ startSec: 0, endSec: 1, text: 'hello there' }], DEFAULT_EDITING_STYLE_SPEC.captions, {}, square);
    expect(ass).toContain('PlayResX: 1080\nPlayResY: 1080');
    // A 9:16 captions file kept from an earlier render moves onto the square frame without stretching.
    const refitted = refitAss(buildStyledAss([{ startSec: 0, endSec: 1, text: 'hello there' }], DEFAULT_EDITING_STYLE_SPEC.captions), square);
    expect(refitted).toBe(ass);
    expect(placeStickers([{ startSec: 0.5, endSec: 1, text: 'fire' }], 3, 'BOTTOM', landscape)[0]).toMatchObject({ x: 875, y: 636 });
    expect(buildTemplateAss({ hookTitle: true, lowerThird: false, endCard: null }, { title: 'Hook', creatorName: '', durationSec: 10 }, landscape))
      .toContain('\\pos(960,146)');
    // Text boxes placed on a taller shape stay inside a shorter one.
    expect(textsOnTimeline([{ id: 't', text: 'x', startSec: 0, endSec: 2, x: 540, y: 1700, preset: 'PLAIN' }], null, 0, square)[0]).toMatchObject({ y: 1080 });
  });

  // M9.6 part 2: every shape renders at its own size, and the still matches the export in that shape too.
  const FORMATS: { format: OutputFormat; extra: Partial<RenderVerticalClipOptions> }[] = [
    // 16:9 keeps the recording's framing: the speaker close-up is ignored.
    { format: 'LANDSCAPE_16_9', extra: { layout: 'CENTER_CROP_9_16', speakerShots: [{ start: 1, end: 2.5, center: 0.3 }] } },
    { format: 'PORTRAIT_4_5', extra: { layout: 'SPLIT_FACECAM_BOTTOM', facecamCrop: { x: 1400, y: 700, width: 480, height: 360 } } },
    { format: 'SQUARE_1_1', extra: { layout: 'TWO_SPEAKER_SPLIT', speakerFaces: [0.3, 0.7] } },
  ];
  for (const { format, extra } of FORMATS) {
    it.skipIf(!hasFfmpeg)(`render ${format} at its own size with the still matching the export`, async () => {
      const frame = frameSizeOf(format);
      const directory = mkdtempSync(join(tmpdir(), `clip-network-format-${format}-`));
      try {
        const source = join(directory, 'source.mp4');
        execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=4',
          '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', source]);
        const look = { ...DEFAULT_EDITING_STYLE_SPEC.captions, animation: 'NONE' as const };
        const options: RenderVerticalClipOptions = {
          sourceVideoPath: source, outputMp4Path: join(directory, 'export.mp4'),
          segments: [{ startSec: 0.2, endSec: 1.6 }, { startSec: 2, endSec: 3.8 }],
          cues: [], captionStyle: 'HIGH_ENERGY', enableSfx: false, frame,
          assScript: buildStyledAss([{ startSec: 0.2, endSec: 3, text: 'captions sit inside every shape' }], look, {}, frame),
          progressBar: { position: 'BOTTOM', color: '#FFD400', durationSec: 3.2 },
          videoFilter: punchInFilter([{ startSec: 1.8, endSec: 2.6 }], 118, frame),
          layout: 'CENTER_CROP_9_16',
          ...extra,
        };
        const result = await renderVerticalShortWithSfx(options);
        expect(result.durationSec).toBeGreaterThan(3);
        const probe = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', 'export.mp4'], { cwd: directory, encoding: 'utf8' });
        expect(probe.trim()).toBe(`${frame.width},${frame.height}`);
        for (const at of [0.6, 2.2]) {
          await renderVerticalShortWithSfx({ ...options, still: { atSec: at, file: 'still.jpg' } });
          execFileSync('ffmpeg', ['-y', '-v', 'error', '-ss', String(at), '-i', 'export.mp4', '-frames:v', '1', 'video.png'], { cwd: directory });
          const size = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', 'still.jpg'], { cwd: directory, encoding: 'utf8' });
          expect(size.trim()).toBe(`${frame.width},${frame.height}`);
          expect({ at, same: Math.min(psnr(directory, 'still.jpg', 'video.png'), 99) }).toEqual({ at, same: expect.toSatisfy((db: number) => db > 32) });
        }
        // The captions are drawn on the picture: the same frame without them differs.
        await renderVerticalShortWithSfx({ ...options, assScript: buildStyledAss([], look, {}, frame), still: { atSec: 0.6, file: 'bare.jpg' } });
        await renderVerticalShortWithSfx({ ...options, still: { atSec: 0.6, file: 'still.jpg' } });
        expect(psnr(directory, 'still.jpg', 'bare.jpg')).toBeLessThan(40);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }, 120_000);
  }
});
