import type { LutId } from '@clip-network/shared';

/**
 * Colour grades as 3D LUTs (Adobe/Resolve `.cube` format, applied with FFmpeg `lut3d`). Each grade is a
 * function from an input colour to an output colour, sampled on a cube grid, so the files are generated
 * here and need no licence. Strength is baked into the file: 0 is the identity, 100 the full grade.
 */

type Rgb = [number, number, number];

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const luma = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** Smooth S-curve around mid grey; `amount` 0 is linear. */
const sCurve = (v: number, amount: number) => mix(v, v * v * (3 - 2 * v), amount);

const GRADES: Record<LutId, (c: Rgb) => Rgb> = {
  // Shadows lean teal, highlights and skin lean orange, a little extra contrast.
  TEAL_ORANGE: (c) => {
    const l = luma(c);
    const shadow = (1 - l) ** 2;
    const light = l ** 1.5;
    return [
      sCurve(c[0] - 0.07 * shadow + 0.08 * light, 0.25),
      sCurve(c[1] + 0.02 * shadow + 0.015 * light, 0.25),
      sCurve(c[2] + 0.07 * shadow - 0.08 * light, 0.25),
    ];
  },
  // Warm, soft late-afternoon light.
  GOLDEN_HOUR: ([r, g, b]) => [r * 1.05 + 0.03, g * 1.0 + 0.012, b * 0.86],
  // Half the colour, more contrast: the silver-retention film look.
  BLEACH_BYPASS: (c) => {
    const l = luma(c);
    return c.map((v) => sCurve(mix(v, l, 0.5), 0.6)) as Rgb;
  },
  // Lifted blacks, softened whites, slightly less colour.
  FADED_MATTE: (c) => {
    const l = luma(c);
    return c.map((v) => 0.07 + mix(v, l, 0.12) * 0.86) as Rgb;
  },
  // Punchy reds and greens, yellow-cyan shift in the blues.
  CROSS_PROCESS: ([r, g, b]) => [sCurve(r, 0.5), sCurve(g, 0.3) * 1.04, 0.1 + b * 0.78],
  // High-contrast black and white.
  NOIR: (c) => {
    const l = sCurve(sCurve(luma(c), 0.8), 0.4);
    return [l, l, l];
  },
};

/** The `.cube` text for a grade at a strength (0-100), sampled on a `size`³ grid. */
export function buildLutCube(id: LutId, strength = 100, size = 33): string {
  const grade = GRADES[id];
  const k = Math.min(100, Math.max(0, strength)) / 100;
  const lines = [`TITLE "Clip Network ${id}"`, `LUT_3D_SIZE ${size}`, 'DOMAIN_MIN 0.0 0.0 0.0', 'DOMAIN_MAX 1.0 1.0 1.0'];
  // .cube order: red changes fastest, then green, then blue.
  for (let bi = 0; bi < size; bi += 1) {
    for (let gi = 0; gi < size; gi += 1) {
      for (let ri = 0; ri < size; ri += 1) {
        const input: Rgb = [ri / (size - 1), gi / (size - 1), bi / (size - 1)];
        const graded = grade(input);
        lines.push(graded.map((v, i) => clamp(mix(input[i]!, v, k)).toFixed(5)).join(' '));
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

/** File name the renderer writes the grade to, next to the captions file in the render folder. */
export const LUT_FILE_NAME = 'grade.cube';
