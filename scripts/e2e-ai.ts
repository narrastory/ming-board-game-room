import assert from 'node:assert/strict';

import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const base = process.argv[2] ?? 'http://localhost:4173/';
  await page.goto(base + '#/ai');
  const board = page.getByRole('group', { name: 'Reversi board' });
  const legalMove = board.locator('[data-legal]').first();
  await legalMove.waitFor({ timeout: 60000 });
  for (const level of ['Beginner', 'Easy', 'Medium', 'Hard', 'Master']) {
    const button = page.getByRole('button', { name: level, exact: true });
    await button.click();
    assert.equal(await button.getAttribute('aria-pressed'), 'true');
  }
  const slider = page.getByRole('slider', { name: 'Max AI thinking time' });
  await slider.focus();
  await slider.press('Home');
  assert.equal(await slider.getAttribute('aria-valuenow'), '1');
  const responseTime = page.evaluate(() => new Promise<number>(resolve => {
    const score = document.querySelector('.score-turn')!;
    let started = 0;
    let searched = false;
    document.querySelector('.board-grid')!.addEventListener('click', () => {
      started = performance.now();
    }, { once: true, capture: true });
    const observer = new MutationObserver(() => {
      searched ||= score.textContent.includes('AI is thinking');
      if (searched && score.textContent === 'Black to move') {
        observer.disconnect();
        resolve(performance.now() - started);
      }
    });
    observer.observe(score, { childList: true, characterData: true, subtree: true });
  }));
  await legalMove.click();
  await page.getByText('AI is thinking').waitFor();
  await page.getByText('Black to move', { exact: true }).waitFor();
  const elapsed = await responseTime;
  assert.ok(elapsed >= 390 && elapsed < 1100, 'Master response took ' + Math.round(elapsed) + ' ms');
  await page.getByRole('button', { name: 'White (second)', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Start a new game?').waitFor();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  assert.equal(await board.locator('.stone').count(), 4);
  const beginner = page.getByRole('button', { name: 'Beginner', exact: true });
  await beginner.click();
  await page.getByRole('button', { name: 'White (second)', exact: true }).click();
  await page.getByText('White to move', { exact: true }).waitFor();
  assert.equal(await board.locator('.stone').count(), 5);
  for (const [width, height] of [[1280, 720], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.screenshot({ path: 'shots/ai-' + width + '.png', fullPage: true });
  }
  let playerMoves = 0;
  while (!(await dialog.isVisible()) && playerMoves < 60) {
    await Promise.race([legalMove.waitFor(), dialog.waitFor()]);
    if (await dialog.isVisible()) break;
    await legalMove.click();
    playerMoves++;
  }
  await dialog.waitFor();
  await dialog.getByRole('button', { name: 'View board', exact: true }).click();
  await page.getByText('Game over', { exact: true }).waitFor();
  assert.ok(playerMoves > 10);
  assert.deepEqual(errors, []);
  console.log('AI levels, time limit, side selection, undo and full game passed');
} finally {
  await browser.close();
}
