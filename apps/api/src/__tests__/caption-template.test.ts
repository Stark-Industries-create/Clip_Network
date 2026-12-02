import { describe, expect, it } from 'vitest';
import {
  captionTemplateError,
  CreateRouteRuleRequestSchema,
  renderCaptionTemplate,
  unknownCaptionPlaceholders,
} from '@clip-network/shared';

const values = { hook: 'Clutch final round', tags: '#gta #clips' };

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
      'The caption template uses {caption}, which is not supported. Use {hook} (or {title}) for the clip title and {tags} for the hashtags.',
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
