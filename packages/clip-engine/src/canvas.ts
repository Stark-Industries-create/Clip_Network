import type { CanvasLook, CaptionLook } from '@clip-network/shared';
import { isStopWord, starIndex } from './styled-edit.js';
import { fittedSize } from './word-cards.js';
import { withScriptFonts } from './script-fonts.js';
import type { FrameSize } from './frame.js';

/**
 * A canvas: the picture sits in a rounded card on a flat colour, with the clip's title above it for the whole clip and the
 * captions below. The colour outside the card is one ASS shape with a rounded hole, drawn under the captions, so the
 * picture itself only needs to be made smaller.
 */
export const CANVAS_CARD = { x: 70, y: 388, width: 940, height: 922, radius: 46 } as const;
/**
 * The part of the 1080x1920 picture the card shows: high enough for the head of a close-up, and down to the end of the
 * wide picture that sits between blurred bands (656 to 1264).
 */
const SHOWN = { top: 205, height: 1060 } as const;

/** Whether a clip can stand on a canvas: a vertical clip, captions below the card, one picture that fills the frame. */
export function canvasFits(scene: { split: boolean; facecam: boolean; captionPosition: CaptionLook['position'] | undefined }, frame: FrameSize) {
  return frame.width === 1080 && frame.height === 1920 && !scene.split && !scene.facecam && scene.captionPosition === 'BOTTOM';
}

/** The picture made smaller and put in its place; the last video filter, after the grade and the zooms. */
export function canvasPictureFilter(captions: Pick<CaptionLook, 'backgroundColor'>) {
  const { x, y, width, height } = CANVAS_CARD;
  return `crop=1080:${SHOWN.height}:0:${SHOWN.top},scale=${width}:${height}:flags=bicubic,` +
    `pad=1080:1920:${x}:${y}:color=0x${captions.backgroundColor.slice(1)}`;
}

/** The same move for the editor's player, as shares of the frame: scale, then the offset of the top left corner. */
export function canvasPlacement() {
  const scale = CANVAS_CARD.width / 1080;
  return { scale, x: CANVAS_CARD.x / 1080, y: (CANVAS_CARD.y - SHOWN.top * scale) / 1920 };
}

const tagColour = (hex: string) => `&H${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}&`.toUpperCase();

/** A card-shaped hole in a full sheet: the hole runs the other way round, which leaves it empty. */
function sheetWithHole() {
  const { x, y, width, height, radius: r } = CANVAS_CARD;
  const [right, bottom] = [x + width, y + height];
  // A pixel larger than the frame on each side, so no edge of the picture shows.
  return 'm -2 -2 l 1082 -2 1082 1922 -2 1922 ' +
    `m ${x + r} ${y} b ${x} ${y} ${x} ${y} ${x} ${y + r} l ${x} ${bottom - r} b ${x} ${bottom} ${x} ${bottom} ${x + r} ${bottom} ` +
    `l ${right - r} ${bottom} b ${right} ${bottom} ${right} ${bottom} ${right} ${bottom - r} l ${right} ${y + r} b ${right} ${y} ${right} ${y} ${right - r} ${y}`;
}

/** The clip's title on up to two lines of about the same length, without hashtags, emoji or a last word left hanging. */
export function canvasTitle(title: string): string[] {
  const words = title.replace(/[{}\\]/g, '').replace(/#[\p{L}\p{N}_]+/gu, '')
    .replace(/[^\p{L}\p{M}\p{N}'\u2019?!$€£₹%&.,:\- ]/gu, '').split(/\s+/).filter(Boolean);
  let kept = words;
  while (kept.length > 1 && kept.join(' ').length > 52) kept = kept.slice(0, -1);
  if (kept.length < words.length) while (kept.length > 1 && isStopWord(kept.at(-1)!)) kept = kept.slice(0, -1);
  if (!kept.length) return [];
  kept = [...kept.slice(0, -1), kept.at(-1)!.replace(/[.,:\-]+$/, '')];
  if (kept.join(' ').length <= 18) return [kept.join(' ')];
  let split = 1;
  const longest = (at: number) => Math.max(kept.slice(0, at).join(' ').length, kept.slice(at).join(' ').length);
  for (let at = 2; at < kept.length; at += 1) if (longest(at) < longest(split)) split = at;
  return kept.length === 1 ? kept : [kept.slice(0, split).join(' '), kept.slice(split).join(' ')];
}

/** The captions file with the canvas and the title drawn first, so the captions stay on top of both. */
export function withCanvas(ass: string, canvas: CanvasLook, input: {
  title: string; captions: Pick<CaptionLook, 'backgroundColor' | 'textColor' | 'highlightColor'>; keywords?: readonly string[];
}): string {
  const events = [`Dialogue: 0,0:00:00.00,9:59:59.00,ClipCanvas,,0,0,0,,{\\an7\\pos(0,0)\\c${tagColour(input.captions.backgroundColor)}\\p1}${sheetWithHole()}{\\p0}`];
  const lines = canvasTitle(input.title).map((line) => (canvas.uppercase ? line.toLocaleUpperCase() : line));
  if (lines.length) {
    const size = Math.min(...lines.map((line) => fittedSize(line, canvas.font, 930, lines.length === 1 ? 128 : 108)));
    const words = lines.flatMap((line) => line.split(' '));
    const star = starIndex(words, input.keywords ?? []);
    const serif = canvas.font.includes('Serif');
    const text = tagColour(input.captions.textColor);
    let index = 0;
    const body = lines.map((line) => line.split(' ').map((word) => {
      const lit = index === star;
      index += 1;
      return lit ? `{\\c${tagColour(input.captions.highlightColor)}${serif ? '\\i1' : ''}}${word}{\\c${text}${serif ? '\\i0' : ''}}` : word;
    }).join(' ')).join('\\N');
    const heavy = !['Anton', 'Permanent Marker', 'Instrument Serif'].includes(canvas.font);
    events.push(`Dialogue: 0,0:00:00.00,9:59:59.00,ClipCanvas,,0,0,0,,{\\an2\\q2\\pos(540,${CANVAS_CARD.y - 34})\\fn${canvas.font}\\b${heavy ? 1 : 0}\\fs${size}\\c${text}}${body}`);
  }
  const style = 'Style: ClipCanvas,Noto Sans,60,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,0,0,0,1';
  // The caption box has the canvas colour, so it cannot be seen there; drawn, it would bite into the card.
  const unboxed = ass.replace(/^(Style: ClipCaption[^,]*,(?:[^,]*,){14})3,[^,]*,/gm, '$11,0,');
  let styled = false;
  return withScriptFonts(unboxed.split('\n').flatMap((line, at, all) => {
    if (!styled && line.startsWith('Style:') && !all[at + 1]?.startsWith('Style:')) { styled = true; return [line, style]; }
    return line.startsWith('Format: Layer') ? [line, ...events] : [line];
  }).join('\n'));
}
