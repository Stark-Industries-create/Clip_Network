import { absoluteLinks, GUIDES, LANDING_PAGES, type Block } from '@/lib/seo-content';
import { HOME_FAQS, SITE_DESCRIPTION, siteUrl } from '@/lib/site-content';

/**
 * The full text of the public landing pages and guides as one Markdown file, for AI answer engines
 * (llmstxt.org convention; public/llms.txt is the short index). Built from lib/seo-content.ts, so it always
 * matches the pages.
 */
/** A block's table as a Markdown table, with its source note under it. */
function table(t: NonNullable<Block['table']>): string[] {
  const row = (cells: string[]) => `| ${cells.map((c) => c.replace(/\|/g, '\\|')).join(' | ')} |`;
  return [[row(t.columns), row(t.columns.map(() => '---')), ...t.rows.map(row)].join('\n'), ...(t.note ? [t.note] : []),
    ...(t.sources ?? []).map(({ href, label }) => `- [${label}](${new URL(href, siteUrl())})`),
  ];
}

function blocks(list: Block[]): string {
  return list
    .map((b) => [
      `### ${b.heading}`,
      ...b.paragraphs,
      ...(b.bullets ?? []).map((x) => `- ${x}`),
      ...(b.ordered ?? []).map((x, i) => `${i + 1}. ${x}`),
      ...(b.table ? table(b.table) : []),
      ...(b.after ?? []),
    ].map((x) => absoluteLinks(x, siteUrl())).join('\n\n'))
    .join('\n\n');
}

function faqs(list: { q: string; a: string }[]): string {
  return list.map((f) => `**${f.q}**\n${f.a}`).join('\n\n');
}

export function GET() {
  const url = siteUrl();
  const parts = [
    '# Clip Network',
    `> ${SITE_DESCRIPTION}`,
    `Site: ${url}. Short index: ${url}/llms.txt. Pricing: ${url}/pricing. Help guide: ${url}/docs.`,
    '## Frequently asked questions',
    faqs(HOME_FAQS),
    ...LANDING_PAGES.flatMap((p) => [
      `## ${p.h1}`,
      `URL: ${url}${p.path}. Updated ${p.updated}.`,
      ...(p.disclosure ? [p.disclosure] : []),
      p.answer,
      '### Steps',
      p.steps.map((s, i) => `${i + 1}. ${s.name}: ${s.text}`).join('\n'),
      blocks(p.blocks),
      '### Questions',
      faqs(p.faqs),
    ]),
    ...GUIDES.flatMap((g) => [
      `## Guide: ${g.h1}`,
      `URL: ${url}/guides/${g.slug}. Updated ${g.updated}.`,
      g.answer,
      blocks(g.blocks),
      '### Questions',
      faqs(g.faqs),
    ]),
  ];
  return new Response(`${parts.join('\n\n')}\n`, {
    headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
  });
}
