import { describe, expect, it } from 'vitest';
import { isSitePath, LANDING_PATHS } from './hosts';
import { GUIDES, LANDING_PAGES, pageTitle } from './seo-content';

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

  it('keeps descriptions short enough for search results and gives every page questions', () => {
    for (const item of [...LANDING_PAGES, ...GUIDES]) {
      expect(item.description.length, item.title).toBeLessThanOrEqual(200);
      expect(item.faqs.length).toBeGreaterThan(0);
    }
  });
});
