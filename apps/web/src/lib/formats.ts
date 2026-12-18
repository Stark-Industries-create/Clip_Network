import { frameSizeOf } from '@clip-network/shared/client';

/** CSS aspect-ratio of a clip's video shape; an unknown or absent format is 9:16. */
export function aspectOf(format: string | null | undefined) {
  const { width, height } = frameSizeOf(format);
  return `${width} / ${height}`;
}

/**
 * Size of a player for a clip of this shape: the whole frame inside `maxHeightVh` of the screen and the width
 * of its container, without bars around the video.
 */
export function playerStyle(format: string | null | undefined, maxHeightVh: number) {
  const { width, height } = frameSizeOf(format);
  return { aspectRatio: `${width} / ${height}`, maxHeight: `${maxHeightVh}vh`, maxWidth: `min(100%, ${(maxHeightVh * width) / height}vh)` };
}

/** The shape as a ratio, such as "4:5"; 9:16 when unknown. */
export function ratioLabel(format: string | null | undefined) {
  const { width, height } = frameSizeOf(format);
  const divisor = (a: number, b: number): number => (b ? divisor(b, a % b) : a);
  const d = divisor(width, height);
  return `${width / d}:${height / d}`;
}

/** Wider than tall (16:9). */
export function isLandscapeFormat(format: string | null | undefined) {
  const { width, height } = frameSizeOf(format);
  return width > height;
}
