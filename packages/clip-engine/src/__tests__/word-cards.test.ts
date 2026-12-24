import { describe, expect, it } from 'vitest';
import { chooseWordCards, fittedSize, hideCaptionsDuring, inkOn, wordCardBlurFilter, wordCardEvents } from '../word-cards.js';
import { canvasFits, canvasPictureFilter, canvasPlacement, canvasTitle, withCanvas } from '../canvas.js';
import { assTime, buildTemplateAss } from '../edit-plan.js';
import { buildStyledAss, highlightAccents } from '../styled-edit.js';
import { BUILT_IN_EDITING_STYLES } from '@clip-network/shared';

const speech = (text: string, step = 0.3, from = 0) => {
  const words = text.split(' ').map((word, index) => ({ text: word, startSec: +(from + index * step).toFixed(3), endSec: +(from + (index + 0.9) * step).toFixed(3) }));
  return { text, startSec: from, endSec: words.at(-1)!.endSec, words };
};
const cues = [speech('So here is how it went for all of us.', 0.4), speech('It was a disaster. Then we rebuilt the company again.', 0.4, 5), speech('And that was the whole story.', 0.4, 10)];
const style = (id: string) => BUILT_IN_EDITING_STYLES.find((entry) => entry.id === `builtin:${id}`)!.spec;

describe('word cards', () => {
  it('shows a phrase that was said, in order, never over the opening or an avoided moment', () => {
    for (const look of ['CUT', 'VEIL'] as const) {
      const cards = chooseWordCards(cues, 13, { look, limit: 3, keywords: ['disaster'] });
      expect(cards.length).toBeGreaterThan(0);
      const said = cues.flatMap((cue) => cue.words.map((word) => word.text.replace(/[.,]/g, '')));
      for (const card of cards) {
        expect(said.join(' ')).toContain(card.words.map((word) => word.text).join(' '));
        expect(card.words.filter((word) => word.key)).toHaveLength(1);
        expect(card.atSec).toBeGreaterThanOrEqual(look === 'CUT' ? 2.5 : 1.5);
        expect(card.durationSec).toBeLessThanOrEqual(3.2);
      }
      const { atSec, durationSec } = cards[0]!;
      const others = chooseWordCards(cues, 13, { look, limit: 3, keywords: ['disaster'], avoid: [{ startSec: atSec, endSec: atSec + durationSec }] });
      expect(others.some((card) => card.atSec < atSec + durationSec && card.atSec + card.durationSec > atSec)).toBe(false);
    }
    expect(chooseWordCards([], 10, { look: 'CUT', limit: 3 })).toEqual([]);
  });

  it('keeps every letter inside the frame and the ink readable on its colour', () => {
    expect(fittedSize('INTERNATIONALISATION', 'Anton', 930, 560)).toBeLessThan(fittedSize('NO', 'Anton', 930, 560));
    expect(fittedSize('NO', 'Anton', 930, 560)).toBe(560);
    expect(inkOn('#FFE600')).toBe('#121214');
    expect(inkOn('#121214')).toBe('#FBF7EE');
  });

  it('changes colour from card to card, and blurs the picture only behind veiled ones', () => {
    const card = (atSec: number) => ({ atSec, durationSec: 1, words: [{ text: 'disaster', startSec: atSec + 0.1, key: true }] });
    const draw = (look: 'CUT' | 'VEIL') => wordCardEvents([card(3), card(8)], { look, limit: 3, font: 'Anton' }, { highlightColor: '#FF4B2B', style: 'WordCard', time: assTime });
    expect(draw('CUT')[0]).toContain('\\c&H2B4BFF&');
    expect(draw('CUT')[2]).toContain('\\c&H141212&');
    expect(draw('CUT')[1]).toContain('}DISASTER');
    expect(wordCardBlurFilter([card(3)], { look: 'CUT', limit: 3, font: 'Anton' })).toBeNull();
    expect(wordCardBlurFilter([card(3)], { look: 'VEIL', limit: 3, font: 'Anton' })).toContain('between(t,3.060,3.940)');
    expect(buildTemplateAss(style('card-cuts').templates, { title: 'x', creatorName: '', durationSec: 12, highlightColor: '#FF4B2B', wordCards: [card(3)] })).toContain('DISASTER');
  });

  it('silences the captions while a card has the frame, and leaves the rest of the file alone', () => {
    const line = (from: string, to: string, text: string) => `Dialogue: 0,${from},${to},ClipCaption,,0,0,0,,${text}`;
    const ass = ['[Events]', line('0:00:01.00', '0:00:03.00', 'before, and into'), line('0:00:03.20', '0:00:03.80', 'under'), line('0:00:02.00', '0:00:06.00', '{\\kf40}fill')].join('\n');
    expect(hideCaptionsDuring(ass, [], assTime)).toBe(ass);
    expect(hideCaptionsDuring(ass, [{ atSec: 2.5, durationSec: 1.5 }], assTime).split('\n')).toEqual([
      '[Events]', line('0:00:01.00', '0:00:02.50', 'before, and into'), line('0:00:02.00', '0:00:02.50', '{\\kf40}fill'),
    ]);
  });
});

describe('canvas', () => {
  it('is for one speaker in a vertical clip with captions below', () => {
    const frame = { width: 1080, height: 1920 };
    const scene = { split: false, facecam: false, captionPosition: 'BOTTOM' as const };
    expect(canvasFits(scene, frame)).toBe(true);
    expect(canvasFits({ ...scene, split: true }, frame)).toBe(false);
    expect(canvasFits({ ...scene, facecam: true }, frame)).toBe(false);
    expect(canvasFits({ ...scene, captionPosition: 'MIDDLE' }, frame)).toBe(false);
    expect(canvasFits(scene, { width: 1080, height: 1080 })).toBe(false);
  });

  it('sets the title on two even lines, without tags or a hanging word', () => {
    expect(canvasTitle('One page a day changed everything #books')).toEqual(['One page a day', 'changed everything']);
    expect(canvasTitle('Short one')).toEqual(['Short one']);
    expect(canvasTitle('🔥')).toEqual([]);
    expect(canvasTitle('This title goes on for much longer than the space above the picture and the').join(' ')).not.toMatch(/ (and|the)$/);
  });

  it('draws the canvas and title under the captions, and shrinks the picture to match the player', () => {
    const { captions, templates } = style('paper-frame');
    const ass = buildStyledAss([speech('Then paint what you remember.')], captions, { keywords: [] });
    const dressed = withCanvas(ass, templates!.canvas!, { title: 'What a year of painting teaches you', captions, keywords: [] });
    const events = dressed.split('\n').filter((line) => line.startsWith('Dialogue:'));
    expect(events.slice(0, 2).every((line) => line.includes(',ClipCanvas,'))).toBe(true);
    expect(events[2]).toContain(',ClipCaption,');
    expect(dressed.match(/^Style: ClipCanvas/gm)).toHaveLength(1);
    // The caption box is left out: on the canvas it is invisible, over the card's edge it is not.
    expect(ass).toMatch(/^Style: ClipCaption,.*,3,16,0,2,64,64,480,1$/m);
    expect(dressed).toMatch(/^Style: ClipCaption,.*,1,0,0,2,64,64,480,1$/m);
    const [, crop, scale, y] = /crop=1080:(\d+):0:\d+,scale=(\d+):\d+:flags=bicubic,pad=1080:1920:70:(\d+)/.exec(canvasPictureFilter(captions))!.map(Number) as [number, number, number, number];
    expect(canvasPlacement().scale).toBeCloseTo(scale / 1080);
    expect(y + crop * canvasPlacement().scale).toBeLessThan(1320);
  });
});

it('takes phrase colours from the style, and never has two captions on screen', () => {
  expect(highlightAccents('#cdb4ff', ['#A8F0D0'])).toEqual(['#CDB4FF', '#A8F0D0']);
  expect(highlightAccents('#FFFFFF')).toHaveLength(6);
  const doubled = { text: "I'm I can't", startSec: 1, endSec: 2, words: [{ text: "I'm", startSec: 1, endSec: 1.9 }, { text: 'I', startSec: 1, endSec: 1.4 }, { text: "can't", startSec: 1.4, endSec: 2 }] };
  const times = buildStyledAss([doubled, { text: 'next one', startSec: 1.9, endSec: 2.6 }], style('night-frame').captions, { keywords: [] })
    .split('\n').flatMap((line) => { const m = /^Dialogue: 0,([^,]+),([^,]+)/.exec(line); return m ? [[m[1]!, m[2]!]] : []; });
  times.slice(1).forEach(([start], index) => expect(times[index]![1]! <= start!).toBe(true));
});
