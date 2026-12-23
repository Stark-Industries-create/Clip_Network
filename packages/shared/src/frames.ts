/*
 * Clip shapes, frame sizes and editing limits, as plain data.
 * This file must not import zod (or anything that does): it is part of the `@clip-network/shared/client` entry,
 * which browser pages import so the validation library stays out of their bundles.
 */

/** Shapes a clip can be made in (frames: OUTPUT_FRAME_SIZES below). */
export const OUTPUT_FORMATS = ['VERTICAL_9_16', 'PORTRAIT_4_5', 'SQUARE_1_1', 'LANDSCAPE_16_9'] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

/** Shortest and longest clip a person can cut, in seconds. */
export const CLIP_EDIT_MIN_SEC = 3;
export const CLIP_EDIT_MAX_SEC = 180;

/**
 * Each format's frame in pixels. 9:16 is the default first shape; a style's `format` or the clip editor makes the
 * others. Every frame's shorter side is 1080, so text and graphics keep their size.
 */
export const OUTPUT_FRAME_SIZES: Readonly<Record<OutputFormat, { width: number; height: number }>> = {
  VERTICAL_9_16: { width: 1080, height: 1920 },
  PORTRAIT_4_5: { width: 1080, height: 1350 },
  SQUARE_1_1: { width: 1080, height: 1080 },
  LANDSCAPE_16_9: { width: 1920, height: 1080 },
};
/** The frame for a format; anything unknown or absent is the 9:16 frame. */
export function frameSizeOf(format: string | null | undefined): { width: number; height: number } {
  return OUTPUT_FRAME_SIZES[format as OutputFormat] ?? OUTPUT_FRAME_SIZES.VERTICAL_9_16;
}

/** How a text box looks: plain words with an outline, on a dark card, or on a light label. */
export const TEXT_BOX_PRESETS = ['PLAIN', 'CARD', 'LABEL'] as const;

/**
 * Speaker shots for the clip's shape. Two people are stacked only on a tall frame; a wider one shows both in a single
 * crop when they fit (halves that wide would show each of them twice), and the whole picture when they do not.
 */
export function shotsForFrame<T extends { center: number; with?: number }>(shots: readonly T[], frame: { width: number; height: number }): T[] {
  if (frame.height / frame.width >= 1.5) return [...shots];
  // The crop's share of a 16:9 recording, less the width of a face.
  const room = (frame.width / frame.height) / (16 / 9) - 0.12;
  return shots.flatMap((shot) => {
    if (shot.with === undefined) return [shot];
    if (shot.with - shot.center > room) return [];
    const { with: _second, ...rest } = shot;
    return [{ ...rest, center: Math.round(((shot.center + shot.with) / 2) * 1000) / 1000 } as T];
  });
}
