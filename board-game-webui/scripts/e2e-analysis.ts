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
  const grid = page.locator('.grid');
  const board = page.getByRole('group', { name: 'Reversi board' });
  const navigation = page.locator('.ply');
  const state = page.locator('.run');
  const cell = (name: string) => board.getByRole('button', { name, exact: true });
  await page.locator('.sq.best .mark').waitFor({ timeout: 60000 });
  assert.match(await page.locator('.sq.best .mark').innerText(), /\d+%/);
  assert.equal(await page.locator('.analysis-score h2').innerText(), 'Expected score');
  assert.equal(await navigation.innerText(), 'Start');
  assert.equal(await page.locator('.analysis-trend .trend').count(), 0);
  await page.getByText('The trend appears after a couple of moves').waitFor();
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
  await page.locator('.candidates li').first().hover();
  await page.locator('.stone.ghost').nth(3).waitFor();
  await page.locator('h1').hover();
  await page.locator('.stone.ghost').first().waitFor({ state: 'hidden' });

  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  const trend = page.locator('.side .trend');
  const trendTop = () => page.locator('.analysis-trend').evaluate(node => node.getBoundingClientRect().top + window.scrollY);
  const initialTrendTop = await trendTop();
  const score = page.locator('.analysis-score');
  const percentages = await score.locator('.odds').innerText();
  const bar = score.locator('.odds-bar > span');
  const barNode = await bar.elementHandle();
  const barWidth = await bar.evaluate(node => node.style.width);
  const candidateWindow = page.locator('.candidate-window');
  const candidates = await candidateWindow.innerText();
  const visits = await candidateWindow.locator('[data-visits]').evaluateAll(rows => rows.map(row => Number(row.getAttribute('data-visits'))));
  assert.ok(visits.length > 0 && visits.every((value, index) => index === 0 || visits[index - 1] >= value));
  await cell('d3').click();
  await navigation.getByText('Move 1 / 1').waitFor();
  assert.equal(await score.locator('.odds').innerText(), percentages);
  assert.equal(await bar.evaluate(node => node.style.width), barWidth);
  assert.equal(await score.getAttribute('data-previous-ply'), '0');
  assert.match(await score.innerText(), /Analysing move 1 · showing move 0 for now/);
  assert.equal(await candidateWindow.innerText(), candidates);
  assert.equal(await candidateWindow.getAttribute('inert'), '');
  assert.equal(await grid.locator('.mark').count(), 0);
  assert.ok(Math.abs(await trendTop() - initialTrendTop) < 2);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.locator('.sq.best .mark').waitFor();
  await trend.waitFor();
  assert.equal(await score.getAttribute('data-previous-ply'), null);
  assert.equal(await candidateWindow.getAttribute('inert'), null);
  assert.equal(await bar.evaluate((node, previous) => node === previous, barNode), true);
  const scroll = await page.evaluate(() => window.scrollY);
  await grid.hover();
  await page.mouse.wheel(0, -100);
  await navigation.getByText('Start · 1 moves', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.scrollY), scroll);
  await page.keyboard.press('ArrowRight');
  await navigation.getByText('Move 1 / 1').waitFor();
  await page.getByRole('button', { name: 'First position' }).click();
  await navigation.getByText('Start · 1 moves', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Latest position' }).getAttribute('title'), 'Latest position (End)');
  await page.keyboard.press('End');
  await navigation.getByText('Move 1 / 1').waitFor();
  const firstDot = page.locator('.recharts-area-dot').first();
  await firstDot.click();
  await navigation.getByText('Start · 1 moves', { exact: true }).waitFor({ timeout: 4000 });
  await cell('c4').click();
  await navigation.getByText('Move 1 / 1').waitFor();
  await page.getByRole('button', { name: 'Copy moves', exact: true }).click();
  await page.getByText('Copied', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'c4');

  const importButton = page.getByRole('button', { name: 'Import', exact: true }).first();
  const dialog = page.getByRole('dialog');
  const record = dialog.getByLabel('Paste a game record');
  const submit = dialog.getByRole('button', { name: 'Import', exact: true });
  await importButton.click();
  assert.equal(await record.getAttribute('placeholder'), 'f5d6c3d3c4');
  await dialog.getByText('Write the moves in order, e.g. f5d6c3d3c4.').waitFor();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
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
  await page.locator('.verdict').waitFor();
  assert.match(await page.locator('.sq.best .mark').innerText(), /^[+−]?\d+\s*exact$/i);
  assert.equal(await page.locator('.candidates li').first().locator('strong').innerText(), await page.locator('.sq.best').getAttribute('aria-label'));

  const tenMoves = endgame.frames.slice(0, 11);
  await importButton.click();
  await record.fill(exportRecord({ frames: tenMoves, cursor: 10 }));
  await submit.click();
  await navigation.getByText('Move 10 / 10').waitFor();
  await page.keyboard.press('Home');
  await navigation.getByText('Start · 10 moves', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Go to move 5', exact: true }).click();
  await navigation.getByText('Move 5 / 10').waitFor();
  await page.locator('.analysis-candidates .candidate-window:not([inert]) .candidate-move').first().waitFor();
  const original = tenMoves[6].square;
  assert.ok(original !== null);
  const candidate = page.locator('.analysis-candidates .candidate-move').filter({
    has: page.locator('.cand-sq').filter({ hasNotText: squareName(original) }),
  }).first();
  await candidate.focus();
  await candidate.press('Enter');
  await navigation.getByText('Move 6 / 6', { exact: true }).waitFor();
  const toast = page.locator('.branch-toast');
  await toast.getByText('New line from move 5; the 5 later moves were removed.').waitFor();
  await toast.getByRole('button', { name: 'Undo', exact: true }).click();
  await navigation.getByText('Move 5 / 10', { exact: true }).waitFor();

  await page.getByRole('button', { name: 'New position' }).click();
  await page.locator('.sq.best .mark').waitFor();
  await cell(squareName(19)).click();
  await page.locator('.sq.best .mark').waitFor();
  await page.locator('h1').hover();
  await page.screenshot({ path: 'shots/analysis-1280.png', fullPage: true });
  await page.getByRole('button', { name: 'New position' }).click();
  await state.getByText('Done').waitFor({ timeout: 120000 });
  assert.match(await page.locator('.engine-numbers').innerText(), /30,000 searches/);
  await cell('d3').click();
  await page.locator('.sq.best .mark').waitFor();
  await page.getByRole('button', { name: 'Previous move' }).click();
  await state.getByText('Done').waitFor();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await state.getByText('Analysing').waitFor();
  await page.waitForFunction(() => {
    const count = document.querySelector('.engine-numbers span')?.textContent;
    return count && Number(count.replace(/\D/g, '')) > 30000;
  });
  assert.deepEqual(errors, []);
  console.log('Analysis, ranking, previews, history, exact results, records and 30,000-search limit passed');
} finally {
  await browser.close();
}
