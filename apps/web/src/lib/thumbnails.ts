'use client';

import { useEffect, useState, type SyntheticEvent } from 'react';

const YOUTUBE_THUMB = /^(https:\/\/i\d?\.ytimg\.com\/vi(?:_webp)?\/[\w-]{6,}\/)(default|mqdefault|hqdefault|sddefault)(\.(?:jpg|webp))(\?.*)?$/;
const YOUTUBE_SHARP = /^(https:\/\/i\d?\.ytimg\.com\/vi(?:_webp)?\/[\w-]{6,}\/)(hq720|maxresdefault)(\.(?:jpg|webp))(\?.*)?$/;
const TWITCH_THUMB = /^(https:\/\/static-cdn\.jtvnw\.net\/.+-)(?:320x180|480x270|640x360)(\.(?:jpg|png|jpeg))$/;

/**
 * The sharpest version of a platform thumbnail: YouTube's small listing sizes (mqdefault is 320x180) become the
 * 1280x720 one, and Twitch's sized thumbnails are asked for at 1280x720. Anything else is returned as it is.
 */
export function sharpThumbnail(url: string): string {
  const youtube = YOUTUBE_THUMB.exec(url);
  if (youtube) return `${youtube[1]}hq720${youtube[3]}`;
  const twitch = TWITCH_THUMB.exec(url);
  if (twitch) return `${twitch[1]}1280x720${twitch[2]}`;
  return url;
}

/** What to show when the sharp version does not exist: YouTube's 480x360 that every video has, or the original. */
export function thumbnailFallback(sharp: string, original: string): string | null {
  const youtube = YOUTUBE_SHARP.exec(sharp);
  if (youtube) return `${youtube[1]}hqdefault${youtube[3]}`;
  return sharp !== original ? original : null;
}

/**
 * An image source that starts at the sharpest thumbnail and steps down when it is missing. YouTube can answer a
 * missing size with a 120x90 grey placeholder instead of an error, so a tiny result steps down too.
 * `failed` is true once nothing is left to try.
 */
export function useSharpImage(original: string | null | undefined) {
  const [src, setSrc] = useState(() => (original ? sharpThumbnail(original) : null));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setSrc(original ? sharpThumbnail(original) : null);
    setFailed(false);
  }, [original]);
  const stepDown = () => {
    const next = src && original ? thumbnailFallback(src, original) : null;
    if (next && next !== src) setSrc(next);
    else setFailed(true);
  };
  return {
    src, failed,
    onError: stepDown,
    onLoad: (event: SyntheticEvent<HTMLImageElement>) => {
      const image = event.currentTarget;
      if (image.naturalWidth > 0 && image.naturalWidth <= 120 && src && YOUTUBE_SHARP.test(src)) stepDown();
    },
  };
}
