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
  await page.getByRole('link', { name: 'Xiangqi', exact: true }).click();
  await page.getByRole('link', { name: /^Play vs AI/ }).click();
  const turn = page.locator('.turn[aria-live="polite"]');
  await turn.getByText('Your move', { exact: true }).waitFor();
  const advanced = page.getByRole('button', { name: 'Advanced', exact: true });
  const drawPreference = page.getByRole('radiogroup', { name: 'Draw preference' });
  assert.equal(await advanced.getAttribute('aria-expanded'), 'false');
  assert.equal(await drawPreference.isVisible(), false);
  await advanced.click();
  assert.equal(await drawPreference.getByRole('radio', { name: 'Prefer a win' }).getAttribute('aria-checked'), 'true');
  const avoidance = page.getByRole('switch', { name: 'Avoid repetition when ahead' });
  assert.equal(await avoidance.getAttribute('aria-checked'), 'true');
  await page.getByRole('radiogroup', { name: 'AI strength' }).getByRole('radio').first().click();
  assert.equal(await avoidance.isDisabled(), true);
  await page.getByText('Available from Medium strength').waitFor();
  await page.getByRole('radio', { name: 'Medium' }).click();
  await drawPreference.getByRole('radio', { name: 'Aggressive' }).click();
  await page.getByText('Takes more risk to win').waitFor();
  await drawPreference.getByRole('radio', { name: 'Balanced' }).click();
  const [emptyHistory, controls] = await Promise.all([
    page.locator('.xiangqi-history .muted').boundingBox(), page.locator('.side > .btn-row').boundingBox(),
  ]);
  assert.ok(emptyHistory && controls && emptyHistory.y + emptyHistory.height <= controls.y, 'Expanded settings keep history and controls separate');
  assert.equal(await page.getByRole('slider').getAttribute('aria-valuenow'), '3');
  await page.getByRole('radio', { name: 'Black (second)' }).click();
  await page.locator('.xiangqi-board.flipped').waitFor();
  const firstAI = page.locator('.xiangqi-record tbody tr').nth(0);
  await firstAI.locator('td').nth(1).getByRole('button').waitFor({ timeout: 60000 });
  assert.equal(await firstAI.locator('td').nth(2).innerText(), '');
  const sideChoice = page.getByRole('radiogroup', { name: 'You play' });
  assert.equal(await sideChoice.isVisible(), false);
  assert.match(await page.locator('.settings-summary').innerText(), /Medium.*3 s per move.*Balanced/);
  assert.equal(await page.locator('.side .btn.primary').count(), 0);
  await page.getByRole('button', { name: 'Adjust', exact: true }).click();
  await sideChoice.waitFor();
  const expandedHistory = await page.locator('.xiangqi-record').boundingBox();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await sideChoice.waitFor({ state: 'hidden' });
  const collapsedHistory = await page.locator('.xiangqi-record').boundingBox();
  assert.ok(expandedHistory && collapsedHistory && collapsedHistory.height > expandedHistory.height, 'Collapsing settings frees space for history');
  const board = page.locator('.xiangqi-grid');
  const before = await board.locator('[data-piece]').evaluateAll(points => points.map(point => [point.getAttribute('data-square'), point.getAttribute('data-piece')]));
  await board.locator('button[data-square="g6"]').click();
  await board.locator('button[data-square="g5"]').click();
  await page.locator('.xiangqi-record tbody tr').nth(1).getByRole('button').waitFor({ timeout: 30000 });
  const history = await page.locator('.xiangqi-record').evaluate(record => {
    const header = record.querySelector('th')!.getBoundingClientRect();
    const last = record.querySelector('tbody tr:last-child')!.getBoundingClientRect();
    return { pageHeight: document.documentElement.scrollHeight,
      visible: last.top >= header.bottom - 1 && last.bottom <= record.getBoundingClientRect().bottom + 1 };
  });
  assert.equal(history.pageHeight, 720);
  assert.ok(history.visible, 'The latest round is visible below the sticky header');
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
