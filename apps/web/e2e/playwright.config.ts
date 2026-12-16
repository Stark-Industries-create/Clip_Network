/**
 * Playwright setup for the clips library checks (docs/CLIPS_LIBRARY_PLAN.md sections 9 and 10).
 *
 * These run against a running stack, normally the local production copy from docker-compose.e2e.yml, never
 * against the live site. They need `@playwright/test` (and, for the accessibility check, `@axe-core/playwright`),
 * which are not project dependencies yet, so they are kept out of the web typecheck and the vitest run:
 * the files end in `.e2e.ts` and the folder is excluded in apps/web/tsconfig.json.
 *
 * Run from apps/web:
 *   npx playwright test -c e2e/playwright.config.ts
 *
 * Environment:
 *   E2E_BASE_URL               the app, default http://127.0.0.1:8080
 *   E2E_STORAGE_STATE          a saved signed-in session for someone who can review clips (owner or admin)
 *   E2E_VIEWER_STORAGE_STATE   a saved signed-in session for someone without clip review (a viewer)
 *   E2E_RECORDING_ID           a recording in that workspace that has clips
 * A test whose session or recording is missing is skipped, not failed, so a partial setup still reports.
 */
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.e2e.ts',
  // The library is checked against one seeded workspace; parallel runs would race on archive and undo.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:8080',
    storageState: process.env.E2E_STORAGE_STATE || undefined,
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
