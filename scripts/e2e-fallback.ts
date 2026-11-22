import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const context = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block' });
  await context.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto((process.argv[2] ?? 'http://localhost:4173/') + '#/analysis');
  await page.getByText('Single-threaded CPU', { exact: true }).waitFor({ timeout: 60000 });
  assert.equal(await page.evaluate(() => crossOriginIsolated), false);
  const record = 'd3c3f5d2d1e3b2g6f4d6c5f3g3c2f6e2c7g5h4h3b1b6f1a1b4d8b3h5c1g4f2a3h6h7a4g7a7e1f7a2c4b5a6e7';
  const beginImport = async () => {
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByLabel('Move record').fill(record);
    await page.getByRole('dialog').getByRole('button', { name: 'Import', exact: true }).click();
  };
  await beginImport();
  await page.getByText('Move 44 / 44', { exact: true }).waitFor();
  // Give the exact solver time to start before superseding it with an opening search.
  await page.waitForTimeout(100);
  await page.getByRole('button', { name: 'First position' }).click();
  await page.locator('.board-cell.best .board-mark').waitFor({ timeout: 1000 });
  await page.getByRole('button', { name: 'Latest position' }).click();
  await page.locator('.win-panel .exact-tag').waitFor({ timeout: 10000 });
  assert.deepEqual(errors, []);
  console.log('Single-thread CPU and cancellable exact endgame passed without a service worker');
} finally {
  await browser.close();
}
