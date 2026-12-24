import { describe, expect, it } from 'vitest';
import { BUILT_IN_EDITING_STYLES, DEPTH_WORD_LOOKS, EditingStyleSpecSchema } from '@clip-network/shared';
import { wordPictureAss } from '@clip-network/clip-engine';
import { depthWordsModel } from '../engines/editing/depth-words.js';
import { planWithRules } from '../engines/editing/editing-styles.js';

describe('depth words', () => {
  it('stays off without a cut-out model', () => {
    expect(depthWordsModel({})).toBeNull();
    expect(depthWordsModel({ PERSON_MASK_MODEL: ' /models/person.tflite ' })).toBe('/models/person.tflite');
  });

  it('draws the word as plain text: no ASS commands from speech', () => {
    const ass = wordPictureAss({ word: '{\\P1}BIG\nDIALOGUE: 0', spoken: 'big' }, 'Anton', 'Noto Sans');
    expect(ass.split('\n').filter((line) => /^dialogue:/i.test(line))).toHaveLength(1);
    expect(ass).toContain('{\\q2}P1BIGDIALOGUE: 0');
  });

  it('letters the word in the face of the style, and other scripts in the caption font', () => {
    expect(wordPictureAss({ word: 'COURAGE', spoken: 'courage' }, 'Anton', 'Noto Sans')).toMatch(/Style: W,Anton,300[\s\S]*COURAGE/);
    expect(wordPictureAss({ word: 'COURAGE', spoken: 'courage' }, 'Caveat', 'Noto Sans')).toMatch(/Style: W,Caveat,[\s\S]*}Courage/);
    expect(wordPictureAss({ word: 'NASA', spoken: 'NASA' }, 'Instrument Serif', 'Noto Sans')).toContain('}NASA');
    expect(wordPictureAss({ word: 'हिम्मत', spoken: 'हिम्मत' }, 'Caveat', 'Noto Sans')).toContain('Style: W,Noto Sans,');
  });

  it('is part of every preset, in every look', () => {
    const looks = BUILT_IN_EDITING_STYLES.map((style) => [style.id, style.spec.motion.depthWords?.look]);
    // A framed picture leaves no room behind the speaker.
    expect(BUILT_IN_EDITING_STYLES.filter((style) => !style.spec.motion.depthWords && !style.spec.templates?.canvas).map((style) => style.id)).toEqual([]);
    expect(new Set(looks.flatMap(([, look]) => look ?? []))).toEqual(new Set(DEPTH_WORD_LOOKS));
    for (const style of BUILT_IN_EDITING_STYLES) expect(EditingStyleSpecSchema.parse(style.spec)).toEqual(style.spec);
  });

  it('is understood in plain words', () => {
    expect(planWithRules('put big words behind the speaker').patch.motion?.depthWords).toEqual({ look: 'LIGHT', limit: 3 });
    expect(planWithRules('box behind the captions').patch.motion?.depthWords).toBeUndefined();
  });
});
