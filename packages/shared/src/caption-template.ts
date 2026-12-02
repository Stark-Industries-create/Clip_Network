/**
 * Posting-rule caption templates.
 *
 * A template is free text with placeholders that are filled in for each clip:
 * - `{hook}`  the clip title
 * - `{title}` the same as `{hook}` (many people write it this way)
 * - `{tags}`  the creator's, the rule's and any campaign's hashtags, space separated
 *
 * Placeholders are case-insensitive and may repeat.
 */

export const CAPTION_PLACEHOLDERS = ['hook', 'title', 'tags'] as const;
export type CaptionPlaceholder = (typeof CAPTION_PLACEHOLDERS)[number];

/** Anything that looks like a placeholder: a word in braces, e.g. `{hook}` or `{ Title }`. */
const PLACEHOLDER = /\{\s*([a-z][a-z0-9_]*)\s*\}/gi;

const isKnown = (name: string): name is CaptionPlaceholder =>
  (CAPTION_PLACEHOLDERS as readonly string[]).includes(name.toLowerCase());

/** The placeholders in a template that are not supported, as written (e.g. `{caption}`), without repeats. */
export function unknownCaptionPlaceholders(template: string): string[] {
  const unknown = new Set<string>();
  for (const match of template.matchAll(PLACEHOLDER)) {
    if (!isKnown(match[1] ?? '')) unknown.add(match[0]);
  }
  return [...unknown];
}

/** Why a template cannot be saved, or null when it is fine. */
export function captionTemplateError(template: string): string | null {
  const unknown = unknownCaptionPlaceholders(template);
  if (!unknown.length) return null;
  return `The caption template uses ${unknown.join(', ')}, which ${unknown.length === 1 ? 'is' : 'are'} not supported. `
    + 'Use {hook} (or {title}) for the clip title and {tags} for the hashtags.';
}

/**
 * Fills in a template. All placeholders are replaced in one pass, so a clip title that itself contains
 * `{tags}` or `$&` comes out as written. Placeholders that are not supported (left over from rules saved
 * before templates were checked) are dropped rather than posted as literal text.
 */
export function renderCaptionTemplate(template: string, values: { hook: string; tags: string }): string {
  return template
    .replace(PLACEHOLDER, (_match, name: string) => {
      const key = name.toLowerCase();
      if (key === 'hook' || key === 'title') return values.hook;
      if (key === 'tags') return values.tags;
      return '';
    })
    .trim();
}
