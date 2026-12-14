/**
 * The size of the picture a render makes. Everything was first laid out on the 1080x1920 (9:16) frame; other
 * shapes (4:5, 1:1, 16:9) reuse that layout. Every shape's shorter side is 1080, so text, stickers and boxes
 * keep their size in pixels; positions move to the same share of the frame's height, measured from the same edge.
 */
export interface FrameSize { width: number; height: number }

/** The 9:16 frame every clip starts with. */
export const VERTICAL_FRAME: Readonly<FrameSize> = { width: 1080, height: 1920 };

/**
 * Bottom margin of bottom captions on the 1080x1920 frame. The Shorts player covers about the bottom 470 px with the
 * title, channel name and sound; a two-line caption whose last line ends 480 px up stays above it (the SAFE_ZONE check
 * in render-review.ts measures this on every render).
 */
export const BOTTOM_CAPTION_MARGIN_V = 480;

/** A distance laid out on the 1080x1920 frame, at the same share of `frame`'s height (unchanged on 9:16). */
export function atHeight(y: number, frame: FrameSize = VERTICAL_FRAME) {
  return Math.round((y * frame.height) / VERTICAL_FRAME.height);
}

/** Wider than tall: the recording's own framing is kept, with no crop, close-ups or split layouts. */
export function isLandscape(frame: FrameSize = VERTICAL_FRAME) {
  return frame.width > frame.height;
}

/** The nearest even number of pixels (video sizes must be even). */
export function even(value: number) {
  return Math.max(2, Math.round(value / 2) * 2);
}

/** Height of a 16:9 picture fitted to the frame's width (608 on a 1080-wide frame). */
export function letterboxHeight(frame: FrameSize = VERTICAL_FRAME) {
  return even((frame.width * 9) / 16);
}

/** Height of the wide 16:9 picture shown `scale` times larger than fit-to-width (its sides cut), capped at the frame. */
export function wideSceneHeight(frame: FrameSize = VERTICAL_FRAME, scale = 1) {
  return Math.min(frame.height, even(letterboxHeight(frame) * Math.max(1, scale)));
}

/** The frame an ASS script was written for (`PlayResX`/`PlayResY`), or the 9:16 frame when it does not say. */
export function assFrame(ass: string): FrameSize {
  const width = Number(/^PlayResX:\s*(\d+)/m.exec(ass)?.[1]);
  const height = Number(/^PlayResY:\s*(\d+)/m.exec(ass)?.[1]);
  return width > 0 && height > 0 ? { width, height } : { ...VERTICAL_FRAME };
}

/**
 * An ASS script written for one frame, moved onto another of the same shorter side: the script's size changes
 * and every vertical margin (styles and events) moves to the same share of the height, so text keeps its size
 * instead of being stretched. `\pos` and `\move` tags are left as they are (captions do not use them).
 */
export function refitAss(ass: string, frame: FrameSize): string {
  const from = assFrame(ass);
  if (from.width === frame.width && from.height === frame.height) return ass;
  const scaleV = (value: string) => String(Math.round((Number(value) * frame.height) / from.height));
  return ass.split('\n').map((line) => {
    if (/^PlayResX:/.test(line)) return `PlayResX: ${frame.width}`;
    if (/^PlayResY:/.test(line)) return `PlayResY: ${frame.height}`;
    if (line.startsWith('Style:')) {
      const fields = line.slice(6).split(',');
      // MarginV is the 22nd field of a v4+ style.
      if (fields.length >= 23) fields[21] = scaleV(fields[21]!.trim());
      return `Style:${fields.join(',')}`;
    }
    const event = /^(Dialogue: [^,]*,[^,]*,[^,]*,[^,]*,[^,]*,[^,]*,[^,]*,)(\d+)(,.*)$/.exec(line);
    return event ? `${event[1]}${scaleV(event[2]!)}${event[3]}` : line;
  }).join('\n');
}
