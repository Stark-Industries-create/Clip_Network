import { describe, expect, it } from 'vitest';
import {
  captionTemplateError,
  clipQuote,
  CreateRouteRuleRequestSchema,
  renderCaptionTemplate,
  unknownCaptionPlaceholders,
} from '@clip-network/shared';

const values = { hook: 'Clutch final round', tags: '#gta #clips' };

describe('clip quotes', () => {
  it('quotes the longest full sentence the clip says, word for word', () => {
    const transcript = "My name's Treek. What's your name? - Ellen. Do you want to swim with a whale shark today?";
    expect(clipQuote(transcript)).toBe('“Do you want to swim with a whale shark today?”');
  });
  it('never quotes the title, a fragment or nothing at all', () => {
    expect(clipQuote('Do you want to swim with a whale shark today?', 'Do you want to swim with a whale shark today')).toBe('');
    expect(clipQuote('we don\'t wash them for-')).toBe('');
    expect(clipQuote('And you need to have a very...')).toBe('');
    expect(clipQuote('You can\'t burn another 15 minutes on another move, because time.', 'You can\'t burn another 15 minutes on another move')).toBe('');
    expect(clipQuote('')).toBe('');
    // ">>" marks a new speaker: a quote stays with one voice and never shows the mark.
    expect(clipQuote("SEE, >> LET'S GET HER >> teamwork makes the dream work.")).toBe('');
    expect(clipQuote("I don't >> I'm telling y'all the dominoes are starting to fall.")).toBe("“I'm telling y'all the dominoes are starting to fall.”");
  });
  it('fills {quote} and leaves no gap when there is none', () => {
    expect(renderCaptionTemplate('{hook}\n\n{quote}\n\n{tags}', { ...values, quote: '“A line.”' })).toBe('Clutch final round\n\n“A line.”\n\n#gta #clips');
    expect(renderCaptionTemplate('{hook}\n\n{quote}\n\n{tags}', values)).toBe('Clutch final round\n\n#gta #clips');
    expect(captionTemplateError('{hook} {quote} {tags}')).toBeNull();
  });
});

describe('caption templates', () => {
  it('fills {hook} and {tags}', () => {
    expect(renderCaptionTemplate('{hook} {tags}', values)).toBe('Clutch final round #gta #clips');
  });

  it('treats {title} as the clip title, like {hook}', () => {
    expect(renderCaptionTemplate('{title} #lacy', values)).toBe('Clutch final round #lacy');
  });

  it('accepts any case and spaces inside the braces, and repeats', () => {
    expect(renderCaptionTemplate('{ Title }! {HOOK} {Tags}', values)).toBe('Clutch final round! Clutch final round #gta #clips');
  });

  it('keeps a clip title as written, even with $ patterns or a placeholder inside it', () => {
    expect(renderCaptionTemplate('{hook} {tags}', { hook: 'Won $& more {tags}', tags: '#x' })).toBe('Won $& more {tags} #x');
  });

  it('never leaves an unsupported placeholder in the caption', () => {
    const caption = renderCaptionTemplate('{caption} {title} {tags}', values);
    expect(caption).toBe('Clutch final round #gta #clips');
    expect(caption).not.toMatch(/\{\s*[a-z]/i);
  });

  it('trims when the tags are empty', () => {
    expect(renderCaptionTemplate('{hook} {tags}', { hook: 'Hi', tags: '' })).toBe('Hi');
  });

  it('leaves braces that are not placeholders alone', () => {
    expect(renderCaptionTemplate('{hook} {} {1st} :-{', values)).toBe('Clutch final round {} {1st} :-{');
  });

  it('lists unsupported placeholders once each', () => {
    expect(unknownCaptionPlaceholders('{hook} {caption} {Creator} {caption} {tags} {title}')).toEqual(['{caption}', '{Creator}']);
    expect(captionTemplateError('{title} #lacy')).toBeNull();
    expect(captionTemplateError('{caption} {tags}')).toBe(
      'The caption template uses {caption}, which is not supported. Use {hook} (or {title}) for the clip title, {tags} for the hashtags and {quote} for a line the clip says.',
    );
  });

  it('rejects a posting rule whose template has an unsupported placeholder', () => {
    const base = {
      creatorId: '6f1c2b8e-2a7e-4c1e-9d3e-1a2b3c4d5e6f',
      socialAccountId: '7a1c2b8e-2a7e-4c1e-9d3e-1a2b3c4d5e6f',
    };
    expect(CreateRouteRuleRequestSchema.safeParse({ ...base, captionTemplate: '{title} #lacy' }).success).toBe(true);
    expect(CreateRouteRuleRequestSchema.parse(base).captionTemplate).toBe('{hook} {tags}');
    const bad = CreateRouteRuleRequestSchema.safeParse({ ...base, captionTemplate: '{name} says {hook}' });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.message).toContain('{name}');
  });
});
