/**
 * Posting-rule caption templates.
 *
 * A template is free text with placeholders that are filled in for each clip:
 * - `{hook}`  the clip title
 * - `{title}` the same as `{hook}` (many people write it this way)
 * - `{tags}`  the creator's, the rule's and any campaign's hashtags, space separated
 * - `{quote}` one full sentence the clip says, word for word in quotation marks (clipQuote); empty when none fits
 *
 * Placeholders are case-insensitive and may repeat.
 */

export const CAPTION_PLACEHOLDERS = ['hook', 'title', 'tags', 'quote'] as const;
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
    + 'Use {hook} (or {title}) for the clip title, {tags} for the hashtags and {quote} for a line the clip says.';
}

/**
 * Fills in a template. All placeholders are replaced in one pass, so a clip title that itself contains
 * `{tags}` or `$&` comes out as written. Placeholders that are not supported (left over from rules saved
 * before templates were checked) are dropped rather than posted as literal text.
 */
export function renderCaptionTemplate(template: string, values: { hook: string; tags: string; quote?: string }): string {
  return template
    .replace(PLACEHOLDER, (_match, name: string) => {
      const key = name.toLowerCase();
      if (key === 'hook' || key === 'title') return values.hook;
      if (key === 'tags') return values.tags;
      if (key === 'quote') return values.quote ?? '';
      return '';
    })
    // An empty {quote} leaves no blank line or double space behind.
    .replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * One full sentence the clip says, for a post's description: word for word, in quotation marks, never reworded.
 * The longest whole sentence of 5 to 25 words that does not repeat the title; empty when the clip has none. Caption
 * tracks mark a new speaker with ">>": a quote never runs across one, so it is never two people's words. Pure.
 */
export function clipQuote(transcript: string, title = ''): string {
  const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();
  const sentences = transcript.replace(/\s+/g, ' ').split(/>>+/).flatMap((turn) => turn.match(/[^.!?।॥]+[.!?।॥]+["')\]]?/gu) ?? [])
    .map((sentence) => sentence.trim().replace(/^[-\u2013\u2014>\s]+/, ''))
    .filter((sentence) => {
      const words = sentence.split(' ').length;
      // Trailing dots mark speech that was cut off; a line holding the title would only repeat it.
      return words >= 5 && words <= 25 && /^[\p{Lu}\p{Lo}\p{N}"'“]/u.test(sentence) && !/(\.\.|…)["')\]]?$/.test(sentence)
        && !(plain(title) && plain(sentence).includes(plain(title)));
    });
  const best = sentences.reduce<string>((longest, sentence) => sentence.length > longest.length ? sentence : longest, '');
  return best ? `“${best}”` : '';
}
