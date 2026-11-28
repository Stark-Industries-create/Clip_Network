import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildLutCube, colorFilter, LUT_FILE_NAME } from '@clip-network/clip-engine';
import type { ColorLook } from '@clip-network/shared';
import { splitColourFilter } from './editor-captions.js';

/** Levels per channel in the lookup table; the browser interpolates between them. */
export const LUT_SIZE = 64;

/**
 * The identity table as raw RGB: LUT_SIZE slices side by side (one per blue level), each LUT_SIZE wide (red)
 * and LUT_SIZE high (green). A 4096 x 64 picture.
 */
export function identityStrip(size = LUT_SIZE) {
  const width = size * size;
  const pixels = Buffer.alloc(width * size * 3);
  const level = (v: number) => Math.round((v * 255) / (size - 1));
  for (let g = 0; g < size; g++) {
    for (let b = 0; b < size; b++) {
      for (let r = 0; r < size; r++) {
        const at = (g * width + b * size + r) * 3;
        pixels[at] = level(r);
        pixels[at + 1] = level(g);
        pixels[at + 2] = level(b);
      }
    }
  }
  return pixels;
}

const made = new Map<string, Promise<Buffer>>();

/**
 * The style's colour as a lookup table (PNG, layout of `identityStrip`), made by running the render's own
 * per-pixel colour filters over the identity table with FFmpeg. Null when the style changes no pixel colours.
 * The picture goes through BT.709 video levels and full-resolution chroma, like a frame of the clip.
 */
export function colourLookupPng(color: ColorLook): Promise<Buffer> | null {
  const { pixel } = splitColourFilter(colorFilter(color));
  if (!pixel) return null;
  const key = `${pixel}|${color.lut ?? ''}|${color.lutStrength ?? 100}`;
  if (!made.has(key)) {
    const job = makeLookup(pixel, color).catch((error: unknown) => { made.delete(key); throw error; });
    made.set(key, job);
  }
  return made.get(key)!;
}

async function makeLookup(filter: string, color: ColorLook) {
  const directory = await mkdtemp(join(tmpdir(), 'clip-network-colour-'));
  try {
    // The grade's LUT file is read from the working folder, as in the render.
    if (color.lut) await writeFile(join(directory, LUT_FILE_NAME), buildLutCube(color.lut, color.lutStrength ?? 100));
    const size = LUT_SIZE;
    const chain = `scale=out_color_matrix=bt709:out_range=tv,format=yuv444p,${filter},scale=in_color_matrix=bt709:in_range=tv,format=rgb24`;
    return await new Promise<Buffer>((resolve, reject) => {
      const ffmpeg = spawn('ffmpeg', ['-hide_banner', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${size * size}x${size}`,
        '-i', 'pipe:0', '-vf', chain, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1'], { cwd: directory });
      const chunks: Buffer[] = [];
      let errors = '';
      const timer = setTimeout(() => ffmpeg.kill('SIGKILL'), 20_000);
      ffmpeg.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
      ffmpeg.stderr.on('data', (chunk: Buffer) => { errors += chunk.toString(); });
      ffmpeg.on('error', reject);
      ffmpeg.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0 && chunks.length) resolve(Buffer.concat(chunks));
        else reject(new Error(`Colour lookup failed: ${errors.trim().split('\n').at(-1) ?? code}`));
      });
      ffmpeg.stdin.on('error', () => undefined);
      ffmpeg.stdin.end(identityStrip(size));
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
