import { describe, expect, it } from 'vitest';
import { BUILT_IN_EDITING_STYLES, EditingStyleSpecSchema } from '@clip-network/shared';
import { buildStyledAss, buildTemplateAss, starIndex, storyHeadline } from '../index.js';

const story = BUILT_IN_EDITING_STYLES.find((s) => s.id === 'builtin:story-headline')!;

describe('starIndex', () => {
  it('prefers a number, then the longest strong word, and skips filler', () => {
    expect(starIndex(['I', 'made', '$50M', 'from', 'nothing'])).toBe(2);
    expect(starIndex(['this', 'changed', 'everything'])).toBe(1);
    expect(starIndex(['and', 'so', 'the'])).toBe(-1);
  });
});

describe('storyHeadline', () => {
  it('drops emoji and hashtags, caps at eight words and splits into two lines with a key word', () => {
    const head = storyHeadline('🔥 He built a 50 million dollar company from his bedroom #shorts')!;
    expect(head.lines.flat()).toEqual(['HE', 'BUILT', 'A', '50', 'MILLION', 'DOLLAR', 'COMPANY']);
    expect(head.lines).toHaveLength(2);
    expect(head.star).toEqual({ line: 0, word: 3 });
  });
  it('returns null for a title with nothing left', () => {
    expect(storyHeadline('🔥 #shorts')).toBeNull();
  });
});

describe('the Story headline style', () => {
  it('is a valid spec with a story headline, star words and a progress bar', () => {
    expect(EditingStyleSpecSchema.parse(story.spec)).toBeTruthy();
    expect(story.spec.templates).toMatchObject({ hookTitle: true, headline: 'STORY', progressBar: 'BOTTOM' });
    expect(story.spec.captions.starWord).toBe(true);
  });

  it('draws the headline as two lines with the key word in the highlight colour', () => {
    const ass = buildTemplateAss(story.spec.templates, {
      title: 'This one habit doubled my income', creatorName: 'Sam', durationSec: 30, highlightColor: '#22E3FF',
    })!;
    const lines = ass.split('\n').filter((line) => line.includes('TemplateHeadline,,'));
    expect(lines).toHaveLength(2);
    expect(ass).toContain('{\\c&HFFE322&\\fscx112\\fscy112}DOUBLED');
    expect(ass).not.toContain('TemplateCard,,');
  });

  it('keeps the old one-line card when the headline is not STORY', () => {
    const ass = buildTemplateAss({ hookTitle: true, lowerThird: false, endCard: null }, { title: 'A title', creatorName: '', durationSec: 20 })!;
    expect(ass).toContain('TemplateCard,,');
    expect(ass).not.toContain('TemplateHeadline,,');
  });

  it('lights exactly one word per caption page', () => {
    const cue = {
      startSec: 0, endSec: 3, text: 'we made forty thousand dollars',
      words: [
        { text: 'we', startSec: 0, endSec: 0.3 }, { text: 'made', startSec: 0.3, endSec: 0.6 },
        { text: 'forty', startSec: 0.6, endSec: 1 }, { text: 'thousand', startSec: 1, endSec: 1.5 },
        { text: 'dollars', startSec: 1.5, endSec: 2 },
      ],
    };
    const ass = buildStyledAss([cue], { ...story.spec.captions, wordsPerLine: 5, lines: 1 });
    const dialogue = ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
    expect(dialogue).toHaveLength(1);
    expect(dialogue[0]!.match(/\\fscx118/g)).toHaveLength(1);
    expect(dialogue[0]).toContain('\\fscx118\\fscy118}THOUSAND');
  });
});

describe('storyHeadline endings', () => {
  it('keeps up to eight words and never ends on a filler word', () => {
    expect(storyHeadline('How I turned one stream into 40 clips')!.lines.flat().at(-1)).toBe('CLIPS');
    expect(storyHeadline('He built a 50 million dollar company from his bedroom')!.lines.flat().at(-1)).toBe('COMPANY');
  });
});
