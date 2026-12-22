import { describe, expect, it } from 'vitest';
import { isSitePath, LANDING_PATHS } from './hosts';
import { GUIDES, LANDING_PAGES, landingJsonLd, landingPage, pageTitle, plainText, splitInlineLinks } from './seo-content';
import { docTitle } from './site-content';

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

  it('maps only existing pages on the /auto-clipper hub, and links each new page from the hub and from prose', () => {
    const hub = landingPage('/auto-clipper')?.hub ?? [];
    const onHub = hub.flatMap((g) => g.paths);
    for (const path of onHub) expect(pageTitle(path), `${path} has no page`).not.toBe(path);
    expect(new Set(onHub).size).toBe(onHub.length);
    const prose = [...LANDING_PAGES, ...GUIDES].flatMap((item) => item.blocks.flatMap((b) => [
      ...b.paragraphs, ...(b.bullets ?? []), ...(b.after ?? []), ...(b.table?.rows.flat() ?? []),
    ])).join(' ');
    for (const path of ['/youtube-clip-maker', '/kick-vod-clipper', '/guides/how-to-clip-a-youtube-video', '/guides/twitch-clip-to-mp4', '/guides/youtube-shorts-size']) {
      expect(onHub, `${path} is on the hub`).toContain(path);
      expect(prose, `${path} is linked from a page`).toContain(`](${path})`);
    }
  });

  it('links the pages Google left out of its index from the text of other pages', () => {
    const prose = LANDING_PAGES.flatMap((p) => p.blocks.flatMap((b) => [...b.paragraphs, ...(b.after ?? [])])).join(' ');
    for (const path of ['/moment-finder', '/eklipse-alternative']) expect(prose, path).toContain(`](${path})`);
  });

  it('writes every monthly price with its currency', () => {
    for (const p of LANDING_PAGES) {
      const cells = p.blocks.flatMap((b) => b.table?.rows.flat() ?? []);
      for (const cell of cells) expect(cell, p.path).not.toMatch(/(?<![$\d.,])\d[\d.,]*\/month/);
    }
  });

  it('keeps every landing page and guide <title> to 70 characters, dropping the brand suffix when needed', () => {
    for (const t of [...LANDING_PAGES.map((p) => p.title), ...GUIDES.map((g) => g.title)]) {
      expect(docTitle(t).absolute.length, t).toBeLessThanOrEqual(70);
    }
    expect(docTitle('Short title').absolute).toBe('Short title · Clip Network');
  });

  it('names the products each comparison compares, and only those', () => {
    for (const p of LANDING_PAGES.filter((x) => x.comparison)) {
      expect(p.competitors?.length, p.path).toBeGreaterThan(0);
      const graph = (landingJsonLd(p) as { '@graph': { '@type': string; name?: string }[] })['@graph'];
      const of = (type: string) => graph.filter((n) => n['@type'] === type).map((n) => n.name).sort();
      // Only our own product is a SoftwareApplication (it can state its offer); competitors are named as companies.
      expect(of('SoftwareApplication'), p.path).toEqual(['Clip Network']);
      expect(of('Organization'), p.path).toEqual(['Clip Network', ...(p.competitors ?? []).map((c) => c.name)].sort());
    }
  });

  it('keeps descriptions short enough for search results and gives every page questions', () => {
    for (const item of [...LANDING_PAGES, ...GUIDES]) {
      expect(item.description.length, item.title).toBeLessThanOrEqual(200);
      expect(item.faqs.length).toBeGreaterThan(0);
    }
  });
});
