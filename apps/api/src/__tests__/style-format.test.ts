import { describe, expect, it } from 'vitest';
import { applyStylePatch, DEFAULT_EDITING_STYLE_SPEC, EditingStyleSpecSchema } from '@clip-network/shared';
import { planWithRules } from '../engines/editing/editing-styles.js';

describe('style output format', () => {
  it('keeps the shape a style asks for and lets a patch change it', () => {
    const square = applyStylePatch(DEFAULT_EDITING_STYLE_SPEC, { format: 'SQUARE_1_1' });
    expect(square.format).toBe('SQUARE_1_1');
    expect(applyStylePatch(square, { captions: { sizePx: 60 } }).format).toBe('SQUARE_1_1');
    expect(applyStylePatch(square, { format: 'LANDSCAPE_16_9' }).format).toBe('LANDSCAPE_16_9');
    expect(applyStylePatch(DEFAULT_EDITING_STYLE_SPEC, {}).format).toBeUndefined();
    expect(EditingStyleSpecSchema.safeParse({ ...DEFAULT_EDITING_STYLE_SPEC, format: 'CINEMA' }).success).toBe(false);
  });

  it('reads shapes and filler removal from plain words', () => {
    expect(planWithRules('make them square').patch.format).toBe('SQUARE_1_1');
    expect(planWithRules('landscape clips for YouTube').patch.format).toBe('LANDSCAPE_16_9');
    expect(planWithRules('for the instagram feed').patch.format).toBe('PORTRAIT_4_5');
    expect(planWithRules('portrait feed please').patch.format).toBe('PORTRAIT_4_5');
    expect(planWithRules('vertical, 9:16').patch.format).toBe('VERTICAL_9_16');
    expect(planWithRules('remove the filler words').patch.motion?.removeFillers).toBe(true);
    expect(planWithRules('bigger captions').patch.format).toBeUndefined();
  });
});
