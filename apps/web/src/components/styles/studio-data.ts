import type { EditingStyleSpec } from '@/lib/editing-style';

/**
 * Shared bits for the brand style wizard and the style studio: preview shapes, the sample clips that ship
 * with the app, and CSS stand-ins for the renderer's fonts and colour looks.
 */

/**
 * Shapes a style can make clips in. The chosen shape is saved with the style, so automatic clips come out
 * in it; a single clip can still be changed in the editor.
 */
export const PREVIEW_ASPECTS = [
  { id: '9:16', ratio: 9 / 16, label: 'Vertical', platforms: ['TikTok', 'YouTube Shorts', 'Instagram Reels'], format: 'VERTICAL_9_16' },
  { id: '1:1', ratio: 1, label: 'Square', platforms: ['LinkedIn', 'Facebook', 'Instagram'], format: 'SQUARE_1_1' },
  { id: '16:9', ratio: 16 / 9, label: 'Landscape', platforms: ['YouTube'], format: 'LANDSCAPE_16_9' },
  { id: '4:5', ratio: 4 / 5, label: 'Portrait', platforms: ['Instagram feed'], format: 'PORTRAIT_4_5' },
] as const;
export type PreviewAspect = (typeof PREVIEW_ASPECTS)[number]['id'];
export type StyleFormat = (typeof PREVIEW_ASPECTS)[number]['format'];
/** The saved format for a shape, and the shape for a saved format (9:16 when the style names none). */
export const formatOfAspect = (id: PreviewAspect): StyleFormat => PREVIEW_ASPECTS.find((a) => a.id === id)?.format ?? 'VERTICAL_9_16';
export const aspectOfFormat = (format: string | null | undefined): PreviewAspect => PREVIEW_ASPECTS.find((a) => a.format === format)?.id ?? '9:16';
export const aspectRatio = (id: PreviewAspect) => PREVIEW_ASPECTS.find((a) => a.id === id)?.ratio ?? 9 / 16;

/** Built-in styles with a sample clip in public/media/styles (the same moment, edited in that style). */
const SAMPLE_CLIPS = ['high-energy', 'bold-creator', 'clean-minimal', 'podcast-premium', 'cinematic', 'comedy'] as const;

/** The sample clip for a built-in style id like "builtin:comedy", or null when that style has none. */
export function sampleFor(styleId: string): { video: string; poster: string } | null {
  const slug = styleId.replace(/^builtin:/, '');
  return (SAMPLE_CLIPS as readonly string[]).includes(slug) ? { video: `/media/styles/${slug}.mp4`, poster: `/media/styles/${slug}.jpg` } : null;
}

/**
 * The studio's background clip. Its own captions sit in the lower quarter, so the stage shows the upper part
 * of the picture and draws the style being edited on top.
 */
export const STUDIO_CLIP = { video: '/media/styles/high-energy.mp4', poster: '/media/styles/high-energy.jpg' };

/** Fonts the renderer has, with the nearest fonts most browsers have. */
export function fontStack(font: EditingStyleSpec['captions']['font']) {
  if (font.includes('Mono')) return `'${font}', ui-monospace, Menlo, Consolas, monospace`;
  if (font.includes('Serif')) return `'${font}', Georgia, 'Times New Roman', serif`;
  return `'${font}', Verdana, 'Segoe UI', Arial, sans-serif`;
}

/** CSS stand-ins for the render's colour look and grade; close enough to compare, not an exact match. */
export function colorFilter(color: EditingStyleSpec['color']) {
  const k = color.intensity / 100;
  const look = {
    NONE: '',
    NATURAL: `contrast(${1 + 0.12 * k}) saturate(${1 + 0.12 * k}) brightness(${1 + 0.05 * k})`,
    VIVID: `contrast(${1 + 0.15 * k}) saturate(${1 + 0.5 * k})`,
    WARM: `sepia(${0.35 * k}) saturate(${1 + 0.2 * k})`,
    COOL: `hue-rotate(${-15 * k}deg) saturate(${1 - 0.1 * k})`,
    MONO: `grayscale(${k}) contrast(${1 + 0.12 * k})`,
    FILM: `contrast(${1 + 0.1 * k}) saturate(${1 - 0.15 * k}) sepia(${0.15 * k})`,
  }[color.profile];
  const g = color.lut ? (color.lutStrength ?? 100) / 100 : 0;
  const grade = !color.lut || g === 0 ? '' : {
    TEAL_ORANGE: `contrast(${1 + 0.1 * g}) saturate(${1 + 0.15 * g}) sepia(${0.12 * g})`,
    GOLDEN_HOUR: `sepia(${0.3 * g}) brightness(${1 + 0.04 * g})`,
    BLEACH_BYPASS: `saturate(${1 - 0.5 * g}) contrast(${1 + 0.25 * g})`,
    FADED_MATTE: `contrast(${1 - 0.15 * g}) saturate(${1 - 0.12 * g}) brightness(${1 + 0.05 * g})`,
    CROSS_PROCESS: `contrast(${1 + 0.15 * g}) hue-rotate(${8 * g}deg) saturate(${1 + 0.2 * g})`,
    NOIR: `grayscale(${g}) contrast(${1 + 0.35 * g})`,
  }[color.lut];
  return [look, grade].filter(Boolean).join(' ') || 'none';
}
