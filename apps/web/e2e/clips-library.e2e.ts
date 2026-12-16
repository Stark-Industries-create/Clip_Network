/**
 * End-to-end checks for the clips library (docs/CLIPS_LIBRARY_PLAN.md section 9, E2E).
 *
 * Selectors follow the roles and names the spec gives the page (the Status radiogroup, the "Search clips"
 * box, the "Play <title>" tile buttons, the More menu), so a test breaks when what a person or a screen
 * reader meets changes, not when a class name does.
 */
import { expect, test, type Page, type Request } from '@playwright/test';

const reviewerSession = process.env.E2E_STORAGE_STATE;
const viewerSession = process.env.E2E_VIEWER_STORAGE_STATE;
const recordingId = process.env.E2E_RECORDING_ID;

/** True for the full library read; the review queue and single-clip reads are different requests. */
function isLibraryListRead(request: Request): boolean {
  if (request.method() !== 'GET') return false;
  const url = new URL(request.url());
  return url.pathname === '/api/v1/clips' && url.searchParams.get('view') === 'list' && !url.searchParams.has('queue');
}

/** Counts library list reads from now on, so a test can prove an action did not refetch the whole list. */
function watchListReads(page: Page) {
  let count = 0;
  const onRequest = (request: Request) => { if (isLibraryListRead(request)) count += 1; };
  page.on('request', onRequest);
  return { get count() { return count; }, stop: () => page.off('request', onRequest) };
}

/** Opens a library URL and waits for the first list read to land, so counts and tiles are real. */
async function openLibrary(page: Page, path = '/clips') {
  const listed = page.waitForResponse((res) => isLibraryListRead(res.request()) && res.ok());
  await page.goto(path);
  await listed;
}

const statusRail = (page: Page) => page.getByRole('radiogroup', { name: 'Status' });
const statusRow = (page: Page, label: string | RegExp) =>
  statusRail(page).getByRole('radio', { name: typeof label === 'string' ? new RegExp(`^${label}`) : label });
const tiles = (page: Page) => page.getByRole('button', { name: /^Play / });

/** The count shown at the right of a Status row, read from its accessible name ("To review 12"). */
async function railCount(page: Page, label: string): Promise<number> {
  const name = (await statusRow(page, label).first().textContent()) ?? '';
  const match = name.match(/(\d+)\s*$/);
  return match ? Number(match[1]) : 0;
}

/** Loads more tiles until at least `n` are rendered, using the real button the spec keeps for keyboards. */
async function renderAtLeast(page: Page, n: number) {
  for (let guard = 0; guard < 10 && (await tiles(page).count()) < n; guard += 1) {
    const more = page.getByRole('button', { name: /^Show \d+ more/ });
    if (!(await more.isVisible())) break;
    await more.click();
  }
}

test.describe('clips library', () => {
  test.skip(!reviewerSession, 'E2E_STORAGE_STATE is not set');

  test('the To review count matches /approvals and Home', async ({ page }) => {
    await openLibrary(page);
    const libraryCount = await railCount(page, 'To review');

    const queue = page.waitForResponse((res) => {
      const url = new URL(res.url());
      return url.pathname === '/api/v1/clips' && url.searchParams.get('queue') === 'review' && res.ok();
    });
    await page.goto('/approvals');
    const queueBody = await (await queue).json() as { data: unknown[] };
    expect(queueBody.data.length).toBe(libraryCount);

    const summary = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/v1/clips/summary' && res.ok());
    await page.goto('/dashboard');
    const summaryBody = await (await summary).json() as { data: { awaitingReview: number } };
    expect(summaryBody.data.awaitingReview).toBe(libraryCount);
  });

  test('filter, search and scroll survive opening a clip and coming back', async ({ page }) => {
    await openLibrary(page, '/clips?status=ready');
    const search = page.getByRole('textbox', { name: 'Search clips' }).or(page.getByRole('searchbox', { name: 'Search clips' }));
    // Search with a word from the first ready clip's title, so the round trip has something to show.
    const firstTitle = ((await tiles(page).first().getAttribute('aria-label')) ?? '').replace(/^Play /, '').replace(/, Ready to post$/, '');
    const word = firstTitle.split(/\s+/).find((w) => w.length > 3) ?? firstTitle.slice(0, 4);
    await search.first().fill(word);
    await expect(page).toHaveURL(/[?&]q=/);

    const total = await tiles(page).count();
    await renderAtLeast(page, 60);
    const target = tiles(page).nth(Math.min(59, Math.max(0, (await tiles(page).count()) - 1)));
    expect(total).toBeGreaterThan(0);
    await target.scrollIntoViewIfNeeded();
    const targetName = await target.getAttribute('aria-label');

    // Open the clip from its title link, then go back.
    const card = target.locator('xpath=ancestor::li[1]');
    await card.getByRole('link').first().click();
    await expect(page).toHaveURL(/\/clips\/[^/?]+$/);
    await page.goBack();

    await expect(page).toHaveURL(/status=ready/);
    await expect(search.first()).toHaveValue(word);
    await expect(statusRow(page, 'Ready to post').first()).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('button', { name: targetName ?? '' }).first()).toBeInViewport();
  });

  for (const path of ['/clips?view=history', '/activity', '/clips?group=source', '/clips?view=list']) {
    test(`old link ${path} still renders`, async ({ page }) => {
      const response = await page.goto(path);
      expect(response?.ok()).toBe(true);
      await expect(page.getByRole('main')).toBeVisible();
      await expect(page.getByRole('alert')).toHaveCount(0);
    });
  }

  test('a recording link still renders', async ({ page }) => {
    test.skip(!recordingId, 'E2E_RECORDING_ID is not set');
    await page.goto(`/clips?recording=${encodeURIComponent(recordingId!)}`);
    await expect(page.getByRole('link', { name: 'Show all clips' }).first()).toBeVisible();
    // One search box and one set of status controls in recording mode.
    await expect(page.getByRole('textbox', { name: /search/i })).toHaveCount(1);
  });

  test('an unknown status shows All', async ({ page }) => {
    await openLibrary(page, '/clips?status=bogus');
    await expect(statusRow(page, 'All').first()).toHaveAttribute('aria-checked', 'true');
  });

  test('?layout=classic renders the old page', async ({ page }) => {
    await openLibrary(page, '/clips?layout=classic');
    // The old page has the chip group and no status rail.
    await expect(page.getByRole('group', { name: 'Filter by status' })).toBeVisible();
    await expect(statusRail(page)).toHaveCount(0);
  });

  test('archive one clip with undo, without reading the whole list again', async ({ page }) => {
    await openLibrary(page, '/clips?status=ready');
    const reads = watchListReads(page);
    const first = tiles(page).first();
    const name = await first.getAttribute('aria-label');
    await first.hover();
    await page.getByRole('button', { name: 'More' }).first().click();
    await page.getByRole('menuitem', { name: 'Archive' }).click();
    await expect(page.getByText('Clip archived.')).toBeVisible();
    await expect(page.getByRole('button', { name: name ?? '' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByRole('button', { name: name ?? '' }).first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(reads.count).toBe(0);
    reads.stop();
  });

  test('bulk archive three clips, then undo, without reading the whole list again', async ({ page }) => {
    await openLibrary(page, '/clips?status=ready');
    const reads = watchListReads(page);
    for (let i = 0; i < 3; i += 1) {
      await tiles(page).nth(i).focus();
      await page.keyboard.press('x');
    }
    await expect(page.getByText(/^3 selected/)).toBeVisible();
    await page.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect(page.getByText('3 clips archived.')).toBeVisible();
    await page.getByRole('button', { name: 'Undo' }).click();
    await page.waitForLoadState('networkidle');
    expect(reads.count).toBe(0);
    reads.stop();
  });

  test('approve from the More menu reads back only that clip', async ({ page }) => {
    await openLibrary(page, '/clips?status=review');
    const approvable = tiles(page).first();
    test.skip((await approvable.count()) === 0, 'Nothing is waiting for review in this workspace');
    const reads = watchListReads(page);
    const singleReads: string[] = [];
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === 'GET' && /^\/api\/v1\/clips\/[^/]+$/.test(path)) singleReads.push(path);
    });
    await approvable.hover();
    await page.getByRole('button', { name: 'More' }).first().click();
    const approve = page.getByRole('menuitem', { name: 'Approve and post' });
    test.skip((await approve.count()) === 0, 'The first waiting clip failed the brand check');
    await approve.click();
    await page.waitForLoadState('networkidle');
    expect(reads.count).toBe(0);
    expect(singleReads.length).toBeGreaterThanOrEqual(1);
  });
});

test.describe('clips library without clip review', () => {
  test.skip(!viewerSession, 'E2E_VIEWER_STORAGE_STATE is not set');
  test.use({ storageState: viewerSession });

  test('Archive, Approve and the thumbs are hidden; Select and Download stay', async ({ page }) => {
    await openLibrary(page);
    const first = tiles(page).first();
    await first.hover();
    await expect(page.getByRole('button', { name: 'Download' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /good pick|bad pick/i })).toHaveCount(0);
    await page.getByRole('button', { name: 'More' }).first().click();
    await expect(page.getByRole('menuitem', { name: 'Select' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Archive' })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'Unarchive' })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'Approve and post' })).toHaveCount(0);
  });
});

test.describe('inbound links', () => {
  test.skip(!reviewerSession, 'E2E_STORAGE_STATE is not set');

  test('Calendar "Post a clip" opens the Ready to post filter', async ({ page }) => {
    await page.goto('/calendar');
    const link = page.getByRole('link', { name: 'Post a clip' }).first();
    await expect(link).toHaveAttribute('href', '/clips?status=ready');
  });
});
