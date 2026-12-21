import { describe, expect, it } from 'vitest';
import { BUILT_IN_EDITING_STYLES, EditingStyleSpecSchema, type CaptionLook } from '@clip-network/shared';
import { buildStyledAss, impactShakeFilter } from '../index.js';

const style = (id: string) => BUILT_IN_EDITING_STYLES.find((s) => s.id === `builtin:${id}`)!;
const cue = { startSec: 0, endSec: 3, text: 'we made fifty thousand dollars' };
const dialogue = (ass: string) => ass.split('\n').filter((line) => line.startsWith('Dialogue:'));

describe('mixed-type built-in styles', () => {
  it('are valid specs', () => {
    for (const id of ['serif-accent', 'glow-keywords', 'stacked-statement', 'grey-reveal', 'one-word', 'condensed-caps', 'handwritten', 'editorial-italic']) {
      expect(EditingStyleSpecSchema.parse(style(id).spec)).toBeTruthy();
    }
  });
});

describe('display fonts', () => {
  it('sets a single-weight accent font at its own weight, and puts bold back after it', () => {
    const caps = style('condensed-caps').spec.captions;
    const body = dialogue(buildStyledAss([cue], { ...caps, wordsPerLine: 5 }))[0]!;
    expect(body).toMatch(/\\fnAnton\\b0[^}]*\}THOUSAND\{\\fnNoto Sans\\b1/);
  });

  it('never asks libass to thicken a single-weight caption font', () => {
    const ass = buildStyledAss([cue], { ...style('serif-accent').spec.captions, font: 'Anton', bold: true, accent: null });
    expect(ass).toMatch(/^Style: ClipCaption,Anton,(?:[^,]*,){5}0,/m);
  });

  it('leaves bold alone for a handwritten base font with an italic serif key word', () => {
    const body = dialogue(buildStyledAss([cue], { ...style('handwritten').spec.captions, wordsPerLine: 5 }))[0]!;
    expect(body).toContain('\\fnInstrument Serif\\i1');
    expect(body).not.toContain('\\b0');
  });
});

describe('accent word', () => {
  const serif = style('serif-accent').spec.captions;

  it('switches only the star word into the italic serif at its own size, and back after it', () => {
    const lines = dialogue(buildStyledAss([cue], { ...serif, wordsPerLine: 5 }));
    const last = lines.at(-1)!;
    expect(last.match(/\\fnNoto Serif\\i1/g)).toHaveLength(1);
    expect(last).toContain('\\fnNoto Serif\\i1\\fscx135\\fscy135}thousand{\\fnNoto Sans\\i0\\fscx100\\fscy100}');
  });

  it('keeps a Devanagari caption in its own font', () => {
    const ass = buildStyledAss([{ startSec: 0, endSec: 2, text: 'हमने पचास हज़ार कमाए' }], { ...serif, wordsPerLine: 4 });
    expect(ass).not.toContain('\\fnNoto Serif');
  });

  it('glows in the highlight colour, and not on a box', () => {
    const glow = style('glow-keywords').spec.captions;
    expect(buildStyledAss([cue], glow)).toMatch(/\\3c&H3B3BFF&\\3a&H70&\\bord\d+\\blur\d+/);
    expect(buildStyledAss([cue], { ...glow, background: true })).not.toContain('\\blur');
  });

  it('puts the star word on a line of its own when stacked, in capitals', () => {
    const stacked = style('stacked-statement').spec.captions;
    const body = dialogue(buildStyledAss([cue], { ...stacked, wordsPerLine: 5 }))[0]!;
    expect(body).toMatch(/\\N\{[^}]*\\fscx190\\fscy190\}THOUSAND\{[^}]*\}\\N/);
  });

  it('leaves a plain star word as before in every animation', () => {
    const plain: CaptionLook = { ...serif, accent: null, starWord: true };
    for (const animation of ['POP', 'HIGHLIGHT', 'WORD_BY_WORD', 'REVEAL'] as const) {
      expect(buildStyledAss([cue], { ...plain, animation })).not.toMatch(/\\fscx118|\\fscx148|\\fscx144|\\fn|\\i1/);
    }
    expect(buildStyledAss([cue], { ...plain, animation: 'KARAOKE' })).toContain('\\fscx112\\fscy112}thousand');
    expect(buildStyledAss([cue], { ...plain, animation: 'NONE' })).toContain('\\fscx118\\fscy118}thousand');
  });

  it('does not glow a word before it is said', () => {
    const glow = { ...style('glow-keywords').spec.captions, animation: 'WORD_BY_WORD' as const, wordsPerLine: 5, lines: 1 };
    const first = dialogue(buildStyledAss([cue], glow))[0]!;
    expect(first).not.toContain('\\3a&H70&');
  });

  it('changes nothing for styles without one', () => {
    const plain: CaptionLook = { ...serif, accent: null, animation: 'NONE' };
    expect(buildStyledAss([cue], plain)).not.toMatch(/\\fn|\\i1|\\blur/);
  });
});

describe('REVEAL', () => {
  it('shows every word from the start, dimming the ones still to come', () => {
    const grey = style('grey-reveal').spec.captions;
    const lines = dialogue(buildStyledAss([cue], grey));
    expect(lines).toHaveLength(5);
    // First event: the first word bright, the other four dimmed but present.
    expect(lines[0]!.match(/\\alpha&HA8&/g)).toHaveLength(4);
    expect(lines[4]).not.toContain('\\alpha&HA8&');
    for (const line of lines) expect(line).not.toContain('\\alpha&HFF&');
  });
});

describe('impact shake', () => {
  it('shakes only around each impact and keeps the frame size', () => {
    const filter = impactShakeFilter([0, 5.2])!;
    expect(filter).toContain('crop=w=iw-32:h=ih-32');
    expect(filter).toContain('between(t,5.200,5.520)');
    expect(filter.endsWith('scale=1080:1920,setsar=1')).toBe(true);
    expect(impactShakeFilter([])).toBeNull();
  });
});
