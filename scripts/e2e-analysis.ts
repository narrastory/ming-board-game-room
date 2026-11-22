import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { gameLegal, isTerminal, squareName } from '../src/engine/board';
import { beginGame, exportRecord, move } from '../src/game/state';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const context = await browser.newContext({
    locale: 'en-US', viewport: { width: 1280, height: 720 }, permissions: ['clipboard-read', 'clipboard-write'],
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !message.text().includes('VerifyEachNodeIsAssignedToAnEp')) errors.push(message.text()); });
  const base = process.argv[2] ?? 'http://localhost:4173/';
  await page.goto(base + '#/analysis');
  const grid = page.locator('.board-grid');
  const board = page.getByRole('group', { name: 'Reversi board' });
  const navigation = page.locator('.ply-label');
  const state = page.locator('.run-status');
  const cell = (name: string) => board.getByRole('button', { name, exact: true });
  await page.locator('.board-cell.best .board-mark').waitFor({ timeout: 60000 });
  assert.match(await page.locator('.board-cell.best .board-mark').innerText(), /\d+%/);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await state.getByText('Paused').waitFor();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await state.getByText('Analysing').waitFor();
  for (const hidden of [true, false]) {
    await page.evaluate(hidden => {
      Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
    await state.getByText(hidden ? 'Paused' : 'Analysing').waitFor();
  }
  await page.locator('.candidate-panel li').first().hover();
  await page.locator('.stone.ghost').nth(3).waitFor();
  await page.locator('h1').hover();
  await page.locator('.stone.ghost').first().waitFor({ state: 'hidden' });
  await cell('d3').click();
  await navigation.getByText('Move 1 / 1').waitFor();
  await page.locator('.board-cell.best .board-mark').waitFor();
  const scroll = await page.evaluate(() => window.scrollY);
  await grid.hover();
  await page.mouse.wheel(0, -100);
  await navigation.getByText('Move 0 / 1').waitFor();
  assert.equal(await page.evaluate(() => window.scrollY), scroll);
  await page.keyboard.press('ArrowRight');
  await navigation.getByText('Move 1 / 1').waitFor();
  await page.getByRole('button', { name: 'First position' }).click();
  await navigation.getByText('Move 0 / 1').waitFor();
  await page.getByRole('button', { name: 'Latest position' }).click();
  const firstDot = page.locator('.recharts-area-dot').first();
  await firstDot.click();
  await navigation.getByText('Move 0 / 1').waitFor({ timeout: 4000 });
  await cell('c4').click();
  await navigation.getByText('Move 1 / 1').waitFor();
  await page.getByRole('button', { name: 'Copy moves', exact: true }).click();
  await page.getByText('Copied', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'c4');

  const importButton = page.getByRole('button', { name: 'Import', exact: true }).first();
  const dialog = page.getByRole('dialog');
  const record = dialog.getByLabel('Move record');
  const submit = dialog.getByRole('button', { name: 'Import', exact: true });
  await importButton.click();
  await record.fill('d3d3');
  await submit.click();
  await dialog.getByText('Move 2 is illegal').waitFor();
  let endgame = beginGame();
  while (endgame.cursor < 55) {
    const frame = endgame.frames[endgame.cursor];
    assert.ok(!isTerminal(frame.game));
    endgame = move(endgame, gameLegal(frame.game)[0]);
  }
  await record.fill(exportRecord(endgame));
  await submit.click();
  await navigation.getByText('Move 55 / 55').waitFor();
  await page.locator('.win-panel .exact-tag').waitFor();
  assert.match(await page.locator('.board-cell.best .board-mark').innerText(), /^[+−]?\d+\s*exact$/i);
  assert.equal(await page.locator('.candidate-panel li').first().locator('strong').innerText(), await page.locator('.board-cell.best').getAttribute('aria-label'));

  await page.getByRole('button', { name: 'New position' }).click();
  await page.locator('.board-cell.best .board-mark').waitFor();
  await cell(squareName(19)).click();
  await page.locator('.board-cell.best .board-mark').waitFor();
  await page.locator('h1').hover();
  await page.screenshot({ path: 'shots/analysis-1280.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('tab', { name: 'Candidates' }).click();
  await page.screenshot({ path: 'shots/analysis-390.png', fullPage: true });
  await page.getByRole('tab', { name: 'Trend' }).click();
  await page.screenshot({ path: 'shots/analysis-trend-390.png', fullPage: true });
  await page.getByRole('tab', { name: 'Moves' }).click();
  await page.getByRole('button', { name: 'New position' }).click();
  await page.getByRole('tab', { name: 'Candidates' }).click();
  await state.getByText('Done').waitFor({ timeout: 120000 });
  assert.match(await page.locator('.engine-metrics').innerText(), /30,000 searches/);
  await cell('d3').click();
  await page.locator('.board-cell.best .board-mark').waitFor();
  await page.getByRole('button', { name: 'Previous move' }).click();
  await state.getByText('Done').waitFor();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await state.getByText('Analysing').waitFor();
  await page.waitForFunction(() => {
    const count = document.querySelector('.engine-metrics span')?.textContent;
    return count && Number(count.replace(/\D/g, '')) > 30000;
  });
  assert.deepEqual(errors, []);
  console.log('Analysis, ranking, previews, history, exact results, records and 30,000-search limit passed');
} finally {
  await browser.close();
}
