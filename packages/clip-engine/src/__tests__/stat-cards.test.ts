import { describe, expect, it } from 'vitest';
import { buildTemplateAss, chooseStatCards, statCardsFor } from '../index.js';

/** One cue per sentence, a third of a second per word. */
function cues(...sentences: string[]) {
  let at = 0;
  return sentences.map((text) => {
    const startSec = at;
    at += text.split(' ').length * 0.33;
    return { startSec, endSec: at, text };
  });
}

describe('chooseStatCards', () => {
  it('picks money, percentages, big numbers and numbers with a unit, as they are said', () => {
    const cards = chooseStatCards(cues(
      'I made $50,000 last month from one video.',
      'That is not luck, it is a system that works.',
      'Engagement went up 70 percent overnight.',
      'Most people quit way before they ever see anything like that happen to them.',
      'And it only took 3 years of doing this.',
    ), 40);
    expect(cards.map((card) => card.text)).toEqual(['$50,000', '70%', '3 YEARS']);
    // Said as the third word of the first sentence.
    expect(cards[0]!.atSec).toBeGreaterThan(0.2);
    expect(cards[0]!.atSec).toBeLessThan(1);
    expect(cards.every((card) => card.durationSec === 1.8)).toBe(true);
  });

  it('leaves out small bare numbers, repeats and numbers too close together', () => {
    const cards = chooseStatCards(cues('There are 2 ways to do it and $100 is one and $100 again and $200 next.'), 30);
    expect(cards.map((card) => card.text)).toEqual(['$100']);
  });

  it('leaves out times, bare years and amounts too long for the card', () => {
    const said = cues('We start at 10am every single day without fail.', 'Back in 2019 nobody believed in this at all, really.',
      'It took 15mins to set up and the rest was easy enough.', 'Now it brings in $1,250,000,000 a year for the company.');
    expect(chooseStatCards(said, 60)).toEqual([]);
    expect(chooseStatCards(cues('It grew 10x and then 2,000 more signed up after the launch went live.'), 30).map((c) => c.text)).toEqual(['10X']);
  });

  it('keeps clear of busy moments and the very end', () => {
    expect(chooseStatCards(cues('I made $50,000 last month.'), 30, [{ startSec: 0, endSec: 2 }])).toEqual([]);
    expect(chooseStatCards(cues('I made $50,000'), 1.2)).toEqual([]);
  });

  it('is off unless the style asks, and keeps clear of the hook title', () => {
    const said = cues('I made $50,000 last month.', 'It felt unreal for a while, honestly.', 'Then I made $90,000 the next month after that one.');
    expect(statCardsFor({ hookTitle: false, lowerThird: false, endCard: null }, said, 30)).toEqual([]);
    expect(statCardsFor({ hookTitle: false, lowerThird: false, endCard: null, statCards: true }, null, 30)).toEqual([]);
    const withHook = statCardsFor({ hookTitle: true, lowerThird: false, endCard: null, statCards: true }, said, 30);
    expect(withHook.map((card) => card.text)).toEqual(['$90,000']);
  });
});

describe('stat cards in the template layer', () => {
  it('draws a rounded card and the number in the highlight colour, above the speaker', () => {
    const ass = buildTemplateAss(undefined, {
      title: 'x', creatorName: '', durationSec: 20, highlightColor: '#FF3B3B',
      statCards: [{ text: '$50,000', atSec: 2, durationSec: 1.8 }],
    })!;
    const box = ass.split('\n').find((line) => line.includes('TemplateStatBox,,'))!;
    const number = ass.split('\n').find((line) => line.includes(',TemplateStat,,'))!;
    expect(box).toMatch(/^Dialogue: 2,0:00:02\.00,0:00:03\.80,/);
    expect(box).toContain('\\an5\\pos(540,420)');
    expect(box).toMatch(/\\p1\}m 36 0 l /);
    expect(number).toContain('\\c&H3B3BFF&}$50,000');
  });

  it('moves the card below captions at the top, and draws nothing without cards or templates', () => {
    const ass = buildTemplateAss(undefined, { title: 'x', creatorName: '', durationSec: 20, captionPosition: 'TOP', statCards: [{ text: '70%', atSec: 2, durationSec: 1.8 }] })!;
    expect(ass).toContain('\\pos(540,1150)');
    expect(buildTemplateAss(undefined, { title: 'x', creatorName: '', durationSec: 20, statCards: [] })).toBeNull();
  });
});
