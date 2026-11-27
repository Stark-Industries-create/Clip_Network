import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildStyledAss, colorFilter, punchInFilter, renderVerticalShortWithSfx, stillSegments, type RenderVerticalClipOptions,
} from '@clip-network/clip-engine';
import { DEFAULT_EDITING_STYLE_SPEC } from '@clip-network/shared';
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
});
