import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { colorFilter } from '@clip-network/clip-engine';
import { splitColourFilter } from '../engines/editing/editor-captions.js';
import { colourLookupPng, identityStrip, LUT_SIZE } from '../engines/editing/editor-colour.js';

let hasFfmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }

/** The PNG's pixels as raw RGB. */
function pixels(png: Buffer) {
  return execFileSync('ffmpeg', ['-v', 'error', '-f', 'png_pipe', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { input: png });
}

describe('Editor colour preview', () => {
  it('splits a style colour into per-pixel filters, the vignette and automatic exposure', () => {
    expect(splitColourFilter(colorFilter({ profile: 'NONE', intensity: 0 }))).toEqual({ pixel: null, vignetteAngle: null, autoExposure: false });
    const film = splitColourFilter(colorFilter({ profile: 'FILM', intensity: 100 }));
    expect(film.pixel).toMatch(/^eq=.*colorbalance=/);
    expect(film.pixel).not.toContain('vignette');
    expect(film.vignetteAngle).toBeCloseTo(0.45);
    const natural = splitColourFilter(colorFilter({ profile: 'NATURAL', intensity: 100 }));
    expect(natural).toMatchObject({ autoExposure: true });
    expect(natural.pixel).not.toContain('normalize');
    expect(splitColourFilter(colorFilter({ profile: 'NONE', intensity: 0, lut: 'NOIR' })).pixel).toContain('lut3d');
  });

  it('lays the identity table out as blue slices of red across and green down', () => {
    const strip = identityStrip(4);
    const at = (r: number, g: number, b: number) => [...strip.subarray((g * 16 + b * 4 + r) * 3, (g * 16 + b * 4 + r) * 3 + 3)];
    expect(at(0, 0, 0)).toEqual([0, 0, 0]);
    expect(at(3, 1, 2)).toEqual([255, 85, 170]);
  });

  it.skipIf(!hasFfmpeg)('bakes the render\'s filters into the table: black and white stays grey, a neutral filter changes little', async () => {
    const mono = pixels(await colourLookupPng({ profile: 'NONE', intensity: 0, lut: 'NOIR' })!);
    expect(mono.length).toBe(LUT_SIZE * LUT_SIZE * LUT_SIZE * 3);
    let colourful = 0;
    for (let i = 0; i < mono.length; i += 3) if (Math.max(Math.abs(mono[i]! - mono[i + 1]!), Math.abs(mono[i + 1]! - mono[i + 2]!)) > 6) colourful++;
    expect(colourful).toBe(0);
    // Saturation 1.0001 changes nothing visible: what is left is the round trip through video levels.
    const neutral = pixels(await colourLookupPng({ profile: 'VIVID', intensity: 0.01 })!);
    const identity = identityStrip();
    let worst = 0;
    for (let i = 0; i < identity.length; i++) worst = Math.max(worst, Math.abs(neutral[i]! - identity[i]!));
    expect(worst).toBeLessThan(12);
  }, 60_000);
});
