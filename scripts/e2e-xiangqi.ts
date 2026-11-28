import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const models: string[] = [];
  const errors: string[] = [];
  page.on('request', request => { if (request.url().endsWith('.onnx')) models.push(request.url()); });
  page.on('pageerror', error => errors.push(error.message));
  const base = process.argv[2] ?? 'http://localhost:4173/';
  await page.goto(base);
  const entry = page.getByRole('link', { name: /^中国象棋 / });
  await entry.waitFor({ timeout: 5000 });
  assert.equal(await page.locator('.game-entry').count(), 3);
  assert.ok(await entry.locator('.xiangqi-piece').count() <= 32);
  assert.equal(await entry.locator('.xiangqi-point.last').count(), 0);
  await entry.click();
  await page.getByRole('heading', { name: '中国象棋', exact: true, level: 1 }).waitFor();
  const board = page.locator('.xiangqi-grid');
  const point = (square: string) => board.locator(`button[data-square="${square}"]`);
  assert.equal(await board.locator('button[aria-disabled="false"]').count(), 4);
  await page.getByRole('link', { name: /^对战 AI/ }).hover();
  assert.equal(await point('e2').locator('.ghost').evaluate(el => getComputedStyle(el).opacity), '0.8');
  assert.equal(await point('h2').evaluate(el => el.classList.contains('focus')), true);
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.evaluate(() => document.fonts.check('500 20px "Noto Serif SC"', '帅仕相马车炮兵将士象卒楚河漢界')), true);
  await point('c4').click();
  await page.getByText('红方先行。点击己方棋子，再点击要走到的位置。', { exact: true }).waitFor();
  await point('c3').click();
  await point('c3').press('Escape');
  assert.equal(await board.locator('.xiangqi-point.selected').count(), 0);
  await point('c3').click();
  await point('c5').click();
  assert.equal(await board.locator('.xiangqi-point.selected').count(), 0);
  await point('c3').press('ArrowUp');
  assert.equal(await point('c4').evaluate(el => el === document.activeElement), true);
  const fixture = JSON.parse(await readFile(new URL('./fixtures/xiangqi-rules.json', import.meta.url), 'utf8'));
  const game = fixture.games.find((item: { id: string }) => item.id === 'arena04:2');
  for (const move of game.moves as string[]) {
    await point(move.slice(0, 2)).click();
    await point(move.slice(2)).click();
  }
  const over = page.getByRole('dialog');
  await over.getByRole('heading', { name: '红方获胜' }).waitFor();
  await over.getByText('将死', { exact: true }).waitFor();
  await over.getByRole('button', { name: '查看棋盘' }).click();
  await page.getByRole('button', { name: '悔棋', exact: true }).click();
  assert.equal(await over.count(), 0);
  await page.getByRole('button', { name: '翻转棋盘' }).click();
  assert.equal(await page.locator('.xiangqi-board.flipped').count(), 1);
  await page.goto(base + '#/xiangqi/learn');
  await page.locator('.xiangqi-board').first().waitFor();
  assert.equal(await page.locator('figure .xiangqi-board.compact').count(), 3);
  assert.deepEqual(models, []);
  assert.deepEqual(errors, []);
  console.log('Xiangqi hub, openings, keyboard, two-player mate and model-free rules passed');
} finally {
  await browser.close();
}
