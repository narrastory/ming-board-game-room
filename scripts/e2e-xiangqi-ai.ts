import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 } });
  await context.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
  const page = await context.newPage();
  const errors: string[] = [];
  const models: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.url().endsWith('.onnx')) models.push(request.url()); });
  const base = process.argv[2] ?? 'http://localhost:4173/';
  await page.goto(base);
  await page.waitForFunction(() => crossOriginIsolated);
  await page.getByRole('link', { name: /^Xiangqi / }).click();
  await page.getByRole('link', { name: /^Play vs AI/ }).click();
  const drawPreference = page.getByRole('combobox', { name: 'Draw preference' });
  assert.equal(await drawPreference.inputValue(), '0.08');
  await drawPreference.selectOption({ label: 'Aggressive' });
  await drawPreference.selectOption({ label: 'Balanced' });
  await page.getByRole('radio', { name: 'Black (second)' }).click();
  await page.locator('.xiangqi-board.flipped').waitFor();
  assert.equal(await page.getByRole('slider').getAttribute('aria-valuenow'), '3');
  const firstAI = page.locator('.xiangqi-record tbody tr').nth(0);
  await firstAI.locator('td').nth(1).getByRole('button').waitFor({ timeout: 60000 });
  assert.equal(await firstAI.locator('td').nth(2).innerText(), '');
  const board = page.locator('.xiangqi-grid');
  const before = await board.locator('[data-piece]').evaluateAll(points => points.map(point => [point.getAttribute('data-square'), point.getAttribute('data-piece')]));
  await board.locator('button[data-square="g6"]').click();
  await board.locator('button[data-square="g5"]').click();
  await page.locator('.xiangqi-record tbody tr').nth(1).getByRole('button').waitFor({ timeout: 30000 });
  const history = await page.locator('.xiangqi-record').evaluate(record => {
    const header = record.querySelector('th')!.getBoundingClientRect();
    const last = record.querySelector('tbody tr:last-child')!.getBoundingClientRect();
    return { pageHeight: document.documentElement.scrollHeight, scrollTop: record.scrollTop, visible: last.top >= header.bottom - 1 };
  });
  assert.equal(history.pageHeight, 720);
  assert.ok(history.scrollTop > 0 && history.visible, 'The latest round is visible below the sticky header');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  assert.equal(await page.locator('.xiangqi-record tbody button').count(), 1);
  assert.deepEqual(await board.locator('[data-piece]').evaluateAll(points => points.map(point => [point.getAttribute('data-square'), point.getAttribute('data-piece')])), before);
  assert.ok(models.length > 0 && models.every(model => model.endsWith('/models/ming-xiangqi-v1.onnx')));
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('radio', { name: 'Black (second)' }).click();
  await firstAI.locator('td').nth(1).getByRole('button').waitFor({ timeout: 30000 });
  assert.deepEqual(errors, []);
  console.log('Xiangqi WASM AI, human as Black, undo and offline reload passed');
} finally {
  await browser.close();
}
