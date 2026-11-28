import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const context = await browser.newContext({ locale: 'zh-CN', permissions: ['clipboard-read', 'clipboard-write'], viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const base = process.argv[2] ?? 'http://localhost:4173/';
  await page.goto(base + '#/xiangqi');
  await page.locator('button[data-square="c2"]').click();
  await page.getByText('第 1 / 1 手', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'English' }).click();
  await page.getByRole('button', { name: 'H8+7', exact: true }).waitFor();

  const importMoves = async (text: string) => {
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox').fill(text);
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  };
  await importMoves('h2e2 h9g7 h0g2');
  await page.getByText('256 / 256 visits', { exact: true }).waitFor({ timeout: 120000 });
  const percentages = (await page.locator('.xiangqi-odds strong').allTextContents()).map(text => Number.parseInt(text));
  assert.equal(percentages.length, 3);
  assert.equal(percentages.reduce((sum, value) => sum + value, 0), 100);
  const top = page.locator('.xiangqi-candidates li.top');
  assert.equal(await top.locator('.cand-value > span').innerText(), Math.round(percentages[2] + percentages[1] / 2) + '%');
  await top.hover();
  assert.equal(await page.locator('.xiangqi-arrow').count(), 1);
  await top.getByRole('button').click();
  await page.getByText('Move 4 / 4', { exact: true }).waitFor();
  await page.keyboard.press('ArrowLeft');
  await page.getByText('Move 3 / 4', { exact: true }).waitFor();
  await page.keyboard.press('ArrowRight');
  await page.getByText('Move 4 / 4', { exact: true }).waitFor();

  const fen = '4k4/9/9/9/9/P8/9/9/9/3K5 b - - 3 15';
  await importMoves(fen);
  await page.getByText('Move 0 / 0', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Copy FEN', exact: true }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), fen);
  await importMoves(fen + ' moves e9e8');
  await page.getByText('Move 1 / 1', { exact: true }).waitFor();
  const firstRound = page.locator('.xiangqi-record tbody tr').first();
  assert.equal(await firstRound.locator('td').nth(0).innerText(), '15');
  assert.equal(await firstRound.locator('td').nth(1).innerText(), '');
  assert.equal(await firstRound.locator('td').nth(2).innerText(), 'K5+1');
  await page.getByRole('button', { name: 'Copy moves', exact: true }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), fen + ' moves e9e8');
  await importMoves('4k4/9 w - - 0 1');
  await page.getByRole('alert').getByText('The FEN is not valid').waitFor();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').fill('h2e2 h9h8');
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await dialog.getByText('Move 2 is illegal').waitFor();
  assert.deepEqual(errors, []);
  console.log('Xiangqi analysis, W/D/L, candidate moves, navigation, notation and FEN/ICCS import and copy passed');
} finally {
  await browser.close();
}
