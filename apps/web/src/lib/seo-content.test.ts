import { describe, expect, it } from 'vitest';
import { isSitePath, LANDING_PATHS } from './hosts';
import { GUIDES, LANDING_PAGES, pageTitle, plainText, splitInlineLinks } from './seo-content';

describe('seo-content', () => {
  it('has one landing page per landing path, all on the public site', () => {
    expect(LANDING_PAGES.map((p) => p.path).sort()).toEqual([...LANDING_PATHS].sort());
    for (const p of LANDING_PAGES) expect(isSitePath(p.path)).toBe(true);
    for (const g of GUIDES) expect(isSitePath(`/guides/${g.slug}`)).toBe(true);
  });

  it('links only to pages that exist', () => {
    for (const item of [...LANDING_PAGES, ...GUIDES]) {
      for (const path of item.related) expect(pageTitle(path), `${path} has no page`).not.toBe(path);
    }
  });

  it('points inline links at pages that exist, and gives the hub and its new guides real incoming links', () => {
    const textOf = (item: (typeof LANDING_PAGES)[number] | (typeof GUIDES)[number]) => item.blocks.flatMap((b) => [
      ...b.paragraphs, ...(b.bullets ?? []), ...(b.ordered ?? []), ...(b.after ?? []), ...(b.table?.rows.flat() ?? []),
    ]);
    const incoming = new Map<string, Set<string>>();
    for (const item of [...LANDING_PAGES, ...GUIDES]) {
      const from = 'path' in item ? item.path : `/guides/${item.slug}`;
      for (const text of textOf(item)) {
        for (const part of splitInlineLinks(text)) {
          if (typeof part === 'string' || !part.href.startsWith('/')) continue;
          expect(pageTitle(part.href), `${from} links to missing ${part.href}`).not.toBe(part.href);
          if (part.href !== from) incoming.set(part.href, (incoming.get(part.href) ?? new Set()).add(from));
        }
      }
      expect(plainText(textOf(item).join(' '))).not.toMatch(/\]\(/);
    }
    for (const slug of ['twitch-vod-to-tiktok', 'clip-approval-workflow']) {
      const from = incoming.get(`/guides/${slug}`) ?? new Set();
      expect(from.size, slug).toBeGreaterThanOrEqual(3);
      expect(from.has('/guides/what-is-stream-clipping'), `${slug} is linked from the hub`).toBe(true);
    }
  });

  it('keeps descriptions short enough for search results and gives every page questions', () => {
    for (const item of [...LANDING_PAGES, ...GUIDES]) {
      expect(item.description.length, item.title).toBeLessThanOrEqual(200);
      expect(item.faqs.length).toBeGreaterThan(0);
    }
  });
});
