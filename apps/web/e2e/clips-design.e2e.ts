/**
 * Design checks for the clips library, at rest, in the Playwright report (docs/CLIPS_LIBRARY_PLAN.md section 9).
 *
 * The rules live in src/lib/design-checks.ts and are unit tested there; this file only drives a real browser,
 * at the two sizes and two themes the spec names, and attaches the findings and a screenshot to the report.
 */
import { expect, test, type Page } from '@playwright/test';
import { checkDesign, collectDesignSamples, formatViolations } from '../src/lib/design-checks';

const reviewerSession = process.env.E2E_STORAGE_STATE;

const SIZES = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
] as const;
const THEMES = ['light', 'dark'] as const;
// The default grid plus the views and filters whose styling the release changed.
const PATHS = ['/clips', '/clips?view=list', '/clips?view=history', '/clips?status=ready'];

async function settle(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  // Move the pointer off the grid so no card overlay is mounted: the checks are for the page at rest.
  await page.mouse.move(0, 0);
}

test.describe('clips library design', () => {
  test.skip(!reviewerSession, 'E2E_STORAGE_STATE is not set');

  for (const size of SIZES) {
    for (const theme of THEMES) {
      for (const path of PATHS) {
        test(`${path} at ${size.width}x${size.height}, ${theme}`, async ({ page }, info) => {
          await page.setViewportSize({ width: size.width, height: size.height });
          await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
          await settle(page, path);

          // The header carries New clip, the one lime fill; main carries everything else.
          const snapshot = await page.evaluate(collectDesignSamples, ['header', 'main']);
          const violations = checkDesign(snapshot, { expectedLimeFills: 1 });
          await info.attach('design-findings.txt', { body: formatViolations(violations) || 'No findings.', contentType: 'text/plain' });
          await info.attach('page.png', { body: await page.screenshot({ fullPage: false }), contentType: 'image/png' });
          expect(formatViolations(violations)).toBe('');

          // No sideways scroll, which matters most at 390 px.
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          expect(overflow).toBeLessThanOrEqual(0);
        });
      }
    }
  }

  test('axe finds no serious issues', async ({ page }) => {
    // The axe runner is optional until it is a dependency; without it the check is reported as skipped.
    let AxeBuilder: (new (options: { page: Page }) => { include: (s: string) => unknown; analyze: () => Promise<{ violations: { id: string; impact?: string | null }[] }> }) | null = null;
    try {
      const moduleName = '@axe-core/playwright';
      AxeBuilder = (await import(moduleName)).default;
    } catch {
      AxeBuilder = null;
    }
    test.skip(!AxeBuilder, '@axe-core/playwright is not installed');
    await settle(page, '/clips');
    const builder = new AxeBuilder!({ page });
    builder.include('main');
    const result = await builder.analyze();
    const serious = result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id);
    expect(serious).toEqual([]);
  });
});
