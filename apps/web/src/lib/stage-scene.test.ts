import { describe, expect, it } from 'vitest';
import { stagePlan } from './stage-scene';

const source = { width: 1920, height: 1080 };
const frame = { width: 1080, height: 1920 };

describe('editor stage', () => {
  it('fills the whole frame when the export does', () => {
    const plan = stagePlan({ kind: 'fill', centerX: 0.5 }, null, source, frame);
    expect(plan.backdrop).toBeNull();
    expect(plan.pieces).toEqual([{ src: { x: 656.25, y: 0, width: 607.5, height: 1080 }, dst: { x: 0, y: 0, width: 1080, height: 1920 } }]);
  });

  it('keeps a close-up inside the picture', () => {
    const wide = { kind: 'wide', scale: 1, focusX: 0.5 } as const;
    expect(stagePlan(wide, 0.02, source, frame).pieces[0]!.src.x).toBe(0);
    expect(stagePlan(wide, 0.98, source, frame).pieces[0]!.src.x).toBe(1920 - 607.5);
  });

  it('shows the wide picture over a blurred backdrop, its sides cut when enlarged', () => {
    const plain = stagePlan({ kind: 'wide', scale: 1, focusX: 0.5 }, null, source, frame);
    expect(plain.backdrop).toEqual({ x: 0, y: 0, width: 1080, height: 1920 });
    expect(plain.pieces[0]!.dst).toEqual({ x: 0, y: 656.25, width: 1080, height: 607.5 });
    const larger = stagePlan({ kind: 'wide', scale: 1.25, focusX: 1 }, null, source, frame).pieces[0]!;
    expect(larger.src).toEqual({ x: 384, y: 0, width: 1536, height: 1080 });
    expect(larger.dst.height).toBeCloseTo(759.4, 1);
  });

  it('stacks two speakers and puts the facecam under the scene', () => {
    const split = stagePlan({ kind: 'split', faces: [0.25, 0.75] }, null, source, frame);
    expect(split.pieces.map((p) => p.dst.y)).toEqual([0, 960]);
    expect(split.pieces[0]!.src.width / split.pieces[0]!.src.height).toBeCloseTo(1080 / 960);
    const cam = stagePlan({ kind: 'facecam', pip: false, x: 0, y: 0, width: 480, height: 270 }, null, source, frame);
    expect(cam.pieces[1]!.dst).toEqual({ x: 0, y: 1152, width: 1080, height: 768 });
    expect(cam.pieces[1]!.src.width / cam.pieces[1]!.src.height).toBeCloseTo(1080 / 768);
  });

  it('leaves a 16:9 clip as it was filmed', () => {
    const plan = stagePlan({ kind: 'whole' }, 0.2, source, source);
    expect(plan.pieces).toEqual([{ src: { x: 0, y: 0, ...source }, dst: { x: 0, y: 0, ...source } }]);
  });

  it('stacks two people between wide shots exactly like the two-speaker split', () => {
    const source = { width: 1920, height: 1080 };
    const frame = { width: 1080, height: 1920 };
    const wide = { kind: 'wide', scale: 1, focusX: 0.5 } as const;
    expect(stagePlan(wide, null, source, frame, [0.3, 0.7])).toEqual(stagePlan({ kind: 'split', faces: [0.3, 0.7] }, null, source, frame));
    expect(stagePlan(wide, null, source, frame, null)).toEqual(stagePlan(wide, null, source, frame));
  });
});
