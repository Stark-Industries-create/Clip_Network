import { describe, expect, it } from 'vitest';
import type { EditingStyle, EditingStyleSpec } from '../../lib/editing-style';
import { editHighlights, featuredStyles, MAX_CHOICES, previewZoom, styleVersionRequest } from './edit-style-choice';

const spec = (motion: Partial<EditingStyleSpec['motion']> = {}, sfx: EditingStyleSpec['audio']['sfx'] = 'OFF', emoji = false) => ({
  captions: { enabled: true, emoji },
  audio: { sfx },
  motion: { punchIns: 0, punchInZoomPct: 125, ...motion },
}) as unknown as EditingStyleSpec;
const style = (id: string, builtIn = true, s = spec()): EditingStyle => ({ id, name: id, description: null, builtIn, spec: s });

const all = [
  'builtin:high-energy', 'builtin:bold-creator', 'builtin:clean-minimal', 'builtin:podcast-premium', 'builtin:documentary',
  'builtin:gaming', 'builtin:viral-pace',
].map((id) => style(id));

describe('featuredStyles', () => {
  it('offers the short-form edit first, then a few common looks and the workspace styles, five at most', () => {
    const list = featuredStyles([...all, style('mine', false), style('mine-2', false)], null);
    expect(list.map((s) => s.id)).toEqual([
      'builtin:viral-pace', 'builtin:high-energy', 'builtin:podcast-premium', 'builtin:clean-minimal', 'mine',
    ]);
    expect(list).toHaveLength(MAX_CHOICES);
  });

  it('always includes the clip’s current style', () => {
    const list = featuredStyles([...all, style('mine', false), style('mine-2', false)], 'builtin:gaming');
    expect(list.map((s) => s.id)).toContain('builtin:gaming');
    expect(list).toHaveLength(MAX_CHOICES);
    expect(featuredStyles(all, 'builtin:documentary').map((s) => s.id)).toContain('builtin:documentary');
  });
});

describe('editHighlights', () => {
  it('names what the edit does in plain words', () => {
    expect(editHighlights(spec({ zoomRhythm: 'FAST', removePauses: true }, 'PUNCHY', true)))
      .toEqual(['Starts on the first word', 'Reframes on every phrase', 'Pauses cut', 'Sound effects', 'Emoji']);
    expect(editHighlights(spec({ punchIns: 1 }))).toEqual(['1 zoom punch-in']);
    expect(editHighlights(spec())).toEqual(['Still framing']);
  });
});

describe('previewZoom', () => {
  it('cuts through tight, wide, punch and wide on FAST, and holds with no zoom', () => {
    const fast = spec({ zoomRhythm: 'FAST' });
    expect([0, 4, 8, 12, 16].map((t) => previewZoom(fast, t))).toEqual([1.12, 1, 1.25, 1, 1.12]);
    expect(previewZoom(spec(), 9)).toBe(1);
    expect(previewZoom(spec({ punchIns: 2 }), 9)).toBe(1.25);
  });

  it('puts the chosen style inside edits, the shape the versions API accepts', () => {
    expect(styleVersionRequest(3, 'builtin:viral-pace')).toEqual({ baseVersion: 3, edits: { editingStyleId: 'builtin:viral-pace' } });
  });
});
