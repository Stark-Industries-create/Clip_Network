import { frameSizeOf } from '@clip-network/shared';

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

/** Wider than tall (16:9). */
export function isLandscapeFormat(format: string | null | undefined) {
  const { width, height } = frameSizeOf(format);
  return width > height;
}
