/** Where the recording's picture goes in the clip's frame: the export's layouts as rectangles to draw. */

export interface Size { width: number; height: number }
export interface Rect { x: number; y: number; width: number; height: number }
/** One piece of the picture: `src` in pixels of the recording, `dst` in pixels of the clip's frame. */
export interface Piece { src: Rect; dst: Rect }
export interface StagePlan {
  /** The part of the frame filled with a blurred copy of the recording first; null for none. */
  backdrop: Rect | null;
  pieces: Piece[];
  /** Plain boxes drawn on top of the pieces before the next piece: the facecam's border, the seam of the split. */
  border: Rect | null;
  seam: Rect | null;
}

/** The preview's scene, decided by the server like the export (`previewScene` in the API). */
export type PreviewScene =
  | { kind: 'whole' }
  | { kind: 'fill'; centerX: number }
  | { kind: 'box'; x: number; y: number; width: number; height: number }
  | { kind: 'split'; faces: [number, number] }
  | { kind: 'facecam'; pip: boolean; x: number; y: number; width: number; height: number }
  | { kind: 'wide'; scale: number; focusX: number };

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(low, high), Math.max(low, value));

/** The largest part of `area` with the shape of `dst`, centred on `centerX` (0-1 of the recording) when given. */
function cover(area: Rect, dst: Size, source: Size, centerX?: number): Rect {
  const width = Math.min(area.width, (area.height * dst.width) / dst.height);
  const height = Math.min(area.height, (area.width * dst.height) / dst.width);
  const middle = centerX === undefined ? area.x + area.width / 2 : centerX * source.width;
  return { x: clamp(middle - width / 2, area.x, area.x + area.width - width), y: area.y + (area.height - height) / 2, width, height };
}

/** The whole recording fitted inside `box`, centred. */
function fit(source: Size, box: Rect): Rect {
  const scale = Math.min(box.width / source.width, box.height / source.height);
  const width = source.width * scale;
  const height = source.height * scale;
  return { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height };
}

/**
 * `closeUp` is the centre (0-1) of the speaker close-up showing now, and `pair` the two people stacked now; both only
 * apply between wide shots.
 */
export function stagePlan(scene: PreviewScene, closeUp: number | null, source: Size, frame: Size, pair?: [number, number] | null): StagePlan {
  if (pair && scene.kind === 'wide') return stagePlan({ kind: 'split', faces: pair }, null, source, frame);
  const whole: Rect = { x: 0, y: 0, width: source.width, height: source.height };
  const full: Rect = { x: 0, y: 0, width: frame.width, height: frame.height };
  const plain = (pieces: Piece[]): StagePlan => ({ backdrop: null, pieces, border: null, seam: null });
  if (scene.kind === 'whole') return plain([{ src: whole, dst: fit(source, full) }]);
  if (closeUp !== null && scene.kind !== 'split' && scene.kind !== 'box' && scene.kind !== 'facecam') return plain([{ src: cover(whole, frame, source, closeUp), dst: full }]);
  if (scene.kind === 'fill') return plain([{ src: cover(whole, frame, source, scene.centerX), dst: full }]);
  if (scene.kind === 'box') {
    const area = { x: scene.x * source.width, y: scene.y * source.height, width: scene.width * source.width, height: scene.height * source.height };
    return plain([{ src: cover(area, frame, source), dst: full }]);
  }
  if (scene.kind === 'split') {
    // As the render: each face from the scene scaled to one and a half halves high, centred at 45 % of its height.
    const half = frame.height / 2;
    const scale = (half * 1.5) / source.height;
    const width = Math.min(source.width, frame.width / scale);
    const height = half / scale;
    const face = (center: number, y: number): Piece => ({
      src: { x: clamp(center * source.width - width / 2, 0, source.width - width), y: clamp(source.height * 0.45 - height / 2, 0, source.height - height), width, height },
      dst: { x: 0, y, width: frame.width, height: half },
    });
    return { ...plain([face(scene.faces[0], 0), face(scene.faces[1], half)]), seam: { x: 0, y: half - 3, width: frame.width, height: 6 } };
  }
  if (scene.kind === 'facecam') {
    // The box is in pixels of the recording fitted to 1920x1080.
    const scale = Math.max(source.width / 1920, source.height / 1080);
    const offsetX = (1920 - source.width / scale) / 2;
    const offsetY = (1080 - source.height / scale) / 2;
    const area = { x: (scene.x - offsetX) * scale, y: (scene.y - offsetY) * scale, width: scene.width * scale, height: scene.height * scale };
    if (scene.pip) {
      const wide = fit(source, full);
      const band = Math.floor(wide.y);
      const margin = (24 * frame.height) / 1920;
      const box = { width: frame.width * 0.6, height: Math.max(64, band - 2 * margin - 12) };
      const cam = fit(area, { x: (frame.width - box.width) / 2, y: (band - box.height) / 2, ...box });
      return {
        backdrop: full, pieces: [{ src: whole, dst: wide }, { src: area, dst: cam }], seam: null,
        border: { x: cam.x - 6, y: cam.y - 6, width: cam.width + 12, height: cam.height + 12 },
      };
    }
    const top: Rect = { x: 0, y: 0, width: frame.width, height: Math.round((frame.height * 1152) / 1920) };
    const bottom: Rect = { x: 0, y: top.height, width: frame.width, height: frame.height - top.height };
    // As the render (SPLIT_SCENE_SCALE): the middle of the scene, one and a half times as large as fitted.
    const height = Math.min(top.height, (frame.width * 9 * 1.5) / 16);
    const game: Rect = { x: 0, y: (top.height - height) / 2, width: frame.width, height };
    return { backdrop: top, pieces: [{ src: cover(whole, game, source), dst: game }, { src: cover(area, bottom, source), dst: bottom }], border: null, seam: null };
  }
  // The wide picture, enlarged by its scale with the sides cut at its focus.
  const scale = Math.max(1, scene.scale);
  const base = fit(source, { ...full, width: frame.width * scale });
  const shown = Math.min(base.width, frame.width);
  const srcWidth = (source.width * shown) / base.width;
  return {
    backdrop: full, border: null, seam: null,
    pieces: [{
      src: { x: (source.width - srcWidth) * clamp(scene.focusX, 0, 1), y: 0, width: srcWidth, height: source.height },
      dst: { x: (frame.width - shown) / 2, y: base.y, width: shown, height: base.height },
    }],
  };
}
