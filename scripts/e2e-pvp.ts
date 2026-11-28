import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { initialGame, gameLegal, isTerminal, play, squareName } from '../src/engine/board';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 720 } });
  await page.addInitScript(() => {
    const frequencies: number[] = [];
    Object.assign(window, { testFrequencies: frequencies });
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (when?: number) {
      frequencies.push(this.frequency.value);
      start.call(this, when);
    };
  });
  const soundPlayed = (frequency: number) => page.waitForFunction(frequency =>
    (window as Window & { testFrequencies?: number[] }).testFrequencies?.includes(frequency), frequency);
  await page.route('**/{ort,models}/**', route => route.abort());
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto((process.argv[2] ?? 'http://localhost:4173/') + '#/pvp');
  await page.waitForFunction(() => crossOriginIsolated);
  const board = page.getByRole('group', { name: 'Reversi board' });
  const square = (sq: number) => board.getByRole('button', { name: squareName(sq), exact: true });
  await square(19).click();
  await page.getByText('White to move', { exact: true }).waitFor();
  await soundPlayed(180);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByText('Black to move', { exact: true }).waitFor();
  let game = initialGame();
  let passed = false;
  for (let ply = 0; !isTerminal(game); ply++) {
    const sq = gameLegal(game)[0];
    await square(sq).click();
    const next = play(game, sq);
    game = next.game;
    if (next.passed) {
      await page.getByRole('status').filter({ hasText: 'has no moves and passes' }).waitFor();
      passed = true;
    }
    if (ply === 8) {
      for (const [width, height] of [[1280, 720], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        await page.screenshot({ path: 'shots/pvp-' + width + '.png', fullPage: true });
      }
    }
  }
  assert.ok(passed);
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  await soundPlayed(523);
  await soundPlayed(659);
  await dialog.getByRole('button', { name: 'View board', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByText('Game over', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'New game', exact: true }).click();
  await page.getByText('Black to move', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log('Two-player game, audio, undo, passes and final score passed');
} finally {
  await browser.close();
}
