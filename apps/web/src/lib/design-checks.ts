/**
 * Design checks for the broadcast control room look (docs/CLIPS_LIBRARY_PLAN.md section 9).
 *
 * The work is split in two so the rules can be unit tested without a browser:
 * - `collectDesignSamples` runs inside a real page (Playwright's `page.evaluate`) and turns every visible
 *   element under the given roots into a plain, serialisable sample of its computed style.
 * - `checkDesign` is pure: it takes those samples and returns every rule that was broken.
 *
 * `collectDesignSamples` must stay self-contained (no imports, no helpers from this module), because
 * Playwright sends the function's source text to the page and runs it there on its own.
 */

/** One visible element, reduced to the computed values the rules look at. */
export interface DesignSample {
  /** A short, readable pointer to the element for the report, such as `button "New clip"`. */
  where: string;
  /** Text owned directly by the element (its own text nodes), plus its title, aria-label and placeholder. */
  text: string;
  backgroundColor: string;
  backgroundImage: string;
  maskImage: string;
  /** The four computed corner radii, as the browser reports them (for example "6px" or "50%"). */
  radii: string[];
  textTransform: string;
  /** Computed font size in px; only meaningful when the element owns visible text. */
  fontSize: number;
  /** True when the element owns visible text (not counting title or aria-label). */
  hasVisibleText: boolean;
}

export interface DesignSnapshot {
  /** The computed colour of the primary (lime) token, read from the page so light and dark both work. */
  limeColor: string;
  samples: DesignSample[];
}

export type DesignRule = 'lime' | 'radius' | 'gradient' | 'mask' | 'dash' | 'uppercase' | 'small-text';

export interface DesignViolation {
  rule: DesignRule;
  where: string;
  detail: string;
}

export interface DesignCheckOptions {
  /** How many lime fills the page may show at rest. The clips library allows exactly 1, the header New clip. */
  expectedLimeFills?: number;
  /** Largest corner radius allowed, in px. */
  maxRadiusPx?: number;
  /** Smallest font size allowed for visible text, in px. */
  minFontPx?: number;
}

const DASHES = /[–—]/;

/** Normalises a CSS colour string so "rgb(1, 2, 3)" and "rgb(1,2,3)" compare equal. */
export function normaliseColor(color: string): string {
  return color.replace(/\s+/g, '').toLowerCase();
}

/**
 * The largest radius in px among the computed corner values. A percentage radius is treated as unbounded,
 * because 50% on any real element is a circle or pill, which the look rules out.
 */
export function largestRadiusPx(radii: string[]): number {
  let largest = 0;
  for (const value of radii) {
    // A corner can be elliptical ("6px 4px"), so every number in it counts.
    for (const part of value.trim().split(/\s+/)) {
      const n = Number.parseFloat(part);
      if (!Number.isFinite(n) || n <= 0) continue;
      largest = Math.max(largest, part.endsWith('%') ? Number.POSITIVE_INFINITY : n);
    }
  }
  return largest;
}

/** Runs every rule over the samples and returns what was broken, in a stable order. */
export function checkDesign(snapshot: DesignSnapshot, options: DesignCheckOptions = {}): DesignViolation[] {
  const expectedLime = options.expectedLimeFills ?? 1;
  const maxRadius = options.maxRadiusPx ?? 6;
  const minFont = options.minFontPx ?? 12;
  const lime = normaliseColor(snapshot.limeColor);
  const violations: DesignViolation[] = [];

  const limeFills = snapshot.samples.filter((s) => normaliseColor(s.backgroundColor) === lime);
  if (limeFills.length !== expectedLime) {
    violations.push({
      rule: 'lime',
      where: limeFills.map((s) => s.where).join(', ') || 'page',
      detail: `${limeFills.length} lime fills, expected ${expectedLime}`,
    });
  }

  for (const s of snapshot.samples) {
    const radius = largestRadiusPx(s.radii);
    if (radius > maxRadius) {
      violations.push({ rule: 'radius', where: s.where, detail: `radius ${Number.isFinite(radius) ? `${radius}px` : 'in %'} is above ${maxRadius}px` });
    }
    if (/gradient\(/i.test(s.backgroundImage)) {
      violations.push({ rule: 'gradient', where: s.where, detail: s.backgroundImage.slice(0, 80) });
    }
    if (s.maskImage && s.maskImage !== 'none') {
      violations.push({ rule: 'mask', where: s.where, detail: s.maskImage.slice(0, 80) });
    }
    if (DASHES.test(s.text)) {
      violations.push({ rule: 'dash', where: s.where, detail: s.text.slice(0, 80) });
    }
    if (s.hasVisibleText && s.textTransform === 'uppercase') {
      violations.push({ rule: 'uppercase', where: s.where, detail: s.text.slice(0, 80) });
    }
    if (s.hasVisibleText && s.fontSize > 0 && s.fontSize < minFont) {
      violations.push({ rule: 'small-text', where: s.where, detail: `${s.fontSize}px text` });
    }
  }
  return violations;
}

/**
 * Reads the samples from a live page. Pass it to `page.evaluate(collectDesignSamples, selectors)`.
 * Elements inside `[data-design-ignore]` are skipped, for third-party widgets the page does not style.
 * Hidden elements and screen-reader-only text are skipped, because the rules are about what people see.
 */
export function collectDesignSamples(rootSelectors: string[]): DesignSnapshot {
  const probe = document.createElement('div');
  probe.style.backgroundColor = 'hsl(var(--primary))';
  probe.style.position = 'absolute';
  probe.style.width = '1px';
  probe.style.height = '1px';
  document.body.appendChild(probe);
  const limeColor = getComputedStyle(probe).backgroundColor;
  probe.remove();

  const samples: DesignSample[] = [];
  const seen = new Set<Element>();
  for (const selector of rootSelectors) {
    for (const root of Array.from(document.querySelectorAll(selector))) {
      for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
        if (seen.has(el)) continue;
        seen.add(el);
        if (el.closest('[data-design-ignore]')) continue;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
        const rect = el.getBoundingClientRect();
        // Screen-reader-only text is clipped to 1px; it is never seen, so its size and case do not matter.
        if (rect.width <= 1 && rect.height <= 1) continue;
        let own = '';
        for (const node of Array.from(el.childNodes)) {
          if (node.nodeType === Node.TEXT_NODE) own += node.textContent ?? '';
        }
        own = own.trim();
        const extra = ['title', 'aria-label', 'placeholder']
          .map((name) => el.getAttribute(name) ?? '')
          .filter(Boolean)
          .join(' ');
        const label = (el.getAttribute('aria-label') || own || el.getAttribute('title') || '').trim().slice(0, 40);
        const mask = style.getPropertyValue('mask-image') || style.getPropertyValue('-webkit-mask-image') || 'none';
        samples.push({
          where: `${el.tagName.toLowerCase()}${label ? ` "${label}"` : ''}`,
          text: [own, extra].filter(Boolean).join(' '),
          backgroundColor: style.backgroundColor,
          backgroundImage: style.backgroundImage,
          maskImage: mask,
          radii: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius],
          textTransform: style.textTransform,
          fontSize: Number.parseFloat(style.fontSize) || 0,
          hasVisibleText: own.length > 0,
        });
      }
    }
  }
  return { limeColor, samples };
}

/** One line per broken rule, for a readable test failure or report. */
export function formatViolations(violations: DesignViolation[]): string {
  return violations.map((v) => `${v.rule}: ${v.where}: ${v.detail}`).join('\n');
}
