'use client';

import { useLayoutEffect, useRef, useState, type SyntheticEvent } from 'react';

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

const YOUTUBE_ANY = /^(https:\/\/i\d?\.ytimg\.com\/vi(?:_webp)?\/[\w-]{6,}\/)(?:default|mqdefault|hqdefault|sddefault|hq720|maxresdefault)(\.(?:jpg|webp))(\?.*)?$/;
const TWITCH_ANY = /^(https:\/\/static-cdn\.jtvnw\.net\/.+-)\d+x\d+(\.(?:jpg|png|jpeg))$/;

/**
 * The thumbnail that suits a box `width` device pixels wide. A 1280 px picture squeezed into a small list row looks
 * jagged, because browsers drop pixels when they shrink a picture that far, so small boxes get the platform's 320 px one.
 */
export function thumbnailForWidth(url: string, width: number): string {
  if (width <= 0) return sharpThumbnail(url);
  const youtube = YOUTUBE_ANY.exec(url);
  if (youtube) return width <= 320 ? `${youtube[1]}mqdefault${youtube[2]}` : sharpThumbnail(url);
  const twitch = TWITCH_ANY.exec(url);
  if (twitch) return `${twitch[1]}${width <= 320 ? '320x180' : width <= 640 ? '640x360' : '1280x720'}${twitch[2]}`;
  return url;
}

/** How wide a 16:9 picture is drawn to cover the image's box, in device pixels (0 before it has a size). */
function drawnWidth(image: HTMLImageElement | null) {
  if (!image) return 0;
  return Math.ceil(Math.max(image.offsetWidth, (image.offsetHeight * 16) / 9) * (window.devicePixelRatio || 1));
}

/** What to show when the sharp version does not exist: YouTube's 480x360 that every video has, or the original. */
export function thumbnailFallback(sharp: string, original: string): string | null {
  const youtube = YOUTUBE_SHARP.exec(sharp);
  if (youtube) return `${youtube[1]}hqdefault${youtube[3]}`;
  return sharp !== original ? original : null;
}

/**
 * An image source in the size its box needs (put `ref` on the image), stepping down when that size is missing. YouTube can answer a
 * missing size with a 120x90 grey placeholder instead of an error, so a tiny result steps down too.
 * `failed` is true once nothing is left to try.
 */
export function useSharpImage(original: string | null | undefined) {
  const ref = useRef<HTMLImageElement>(null);
  // Chosen once the box is measured, before the first paint, so only the size in use is downloaded.
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    setSrc(original ? thumbnailForWidth(original, drawnWidth(ref.current)) : null);
    setFailed(false);
  }, [original]);
  const stepDown = () => {
    const next = src && original ? thumbnailFallback(src, original) : null;
    if (next && next !== src) setSrc(next);
    else setFailed(true);
  };
  return {
    ref, src, failed,
    onError: stepDown,
    onLoad: (event: SyntheticEvent<HTMLImageElement>) => {
      const image = event.currentTarget;
      if (image.naturalWidth > 0 && image.naturalWidth <= 120 && src && YOUTUBE_SHARP.test(src)) stepDown();
    },
  };
}
