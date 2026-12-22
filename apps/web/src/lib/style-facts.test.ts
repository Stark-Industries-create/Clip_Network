import { describe, expect, it } from 'vitest';
import { styleFacts, styleStory, type EditingStyleSpec } from './editing-style';

const spec = (over: Partial<EditingStyleSpec> = {}): EditingStyleSpec => ({
  captions: { enabled: true, animation: 'KARAOKE' } as EditingStyleSpec['captions'],
  audio: { denoise: false, voiceEq: false, compress: false, sfx: 'OFF' },
  color: { profile: 'NONE', intensity: 0 },
  motion: { punchIns: 0, punchInZoomPct: 100 },
  ...over,
});

describe('styleStory', () => {
  it('splits who a style is for from what it does', () => {
    expect(styleStory('Debates and opinions: the claim first.')).toEqual({ bestFor: 'Debates and opinions', does: 'The claim first.' });
  });
  it('keeps a description without that shape whole', () => {
    expect(styleStory('My own look')).toEqual({ bestFor: null, does: 'My own look' });
    expect(styleStory(null)).toEqual({ bestFor: null, does: null });
  });
});

describe('styleFacts', () => {
  it('leaves out graphics and cuts a style does not use', () => {
    expect(styleFacts(spec()).map((fact) => fact.label)).toEqual(['Captions', 'Picture', 'Camera', 'Sound']);
    expect(styleFacts(spec())[1]).toEqual({ label: 'Picture', value: 'As recorded' });
  });
  it('names the graphics and cuts it does use', () => {
    const facts = styleFacts(spec({
      motion: { punchIns: 3, punchInZoomPct: 118, removePauses: true, removeFillers: true },
      templates: { hookTitle: true, lowerThird: false, endCard: null, statCards: true },
    }));
    expect(facts.find((fact) => fact.label === 'Camera')?.value).toBe('Up to 3 zooms');
    expect(facts.find((fact) => fact.label === 'Graphics')?.value).toBe('Title at the start, number cards');
    expect(facts.find((fact) => fact.label === 'Cuts out')?.value).toBe('Pauses, filler words');
  });
});
