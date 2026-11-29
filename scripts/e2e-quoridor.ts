import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright-core';
import { parseAction } from '../src/quoridor/actions';
import { wallRect } from '../src/quoridor/geometry';

const base = process.argv[2] ?? 'http://localhost:4173/';
const browser = await chromium.launch({ channel: 'chrome' });

async function wallPoint(page: Page, name: string) {
  await page.locator('.quoridor-grid').waitFor();
  const bounds = await page.locator('.quoridor-grid').boundingBox();
  assert.ok(bounds);
  const wall = wallRect(parseAction(name), 'north');
  return { x: bounds.x + (wall.x + wall.width / 2 + 0.9) / 44 * bounds.width,
    y: bounds.y + (wall.y + wall.height / 2) / 44 * bounds.height };
}

async function move(page: Page, square: string) {
  await page.locator(`.quoridor-cell[data-square="${parseAction(square)}"]`).click();
}

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
  page.setDefaultTimeout(6000);
  const models = new Set<string>();
  page.on('request', request => { if (request.url().endsWith('.onnx')) models.add(request.url()); });
  await page.goto(base);
  for (const path of ['reversi', 'gomoku', 'xiangqi', 'quoridor']) {
    await page.locator(`.game-entry[href="#/${path}"]`).waitFor();
  }
  assert.equal(await page.locator('.game-planned').count(), 0);
  await page.locator('.game-entry[href="#/quoridor"]').click();
  await page.locator('.quoridor-home .mode').first().waitFor();
  assert.equal(await page.locator('.quoridor-home .mode').count(), 4);
  await page.locator('.mode[href="#/quoridor/ai"]').hover();
  await page.locator('.quoridor-cell[data-square="13"] .home-choice.active').waitFor();
  await move(page, 'd9');
  await page.waitForURL('**/#/quoridor/pvp');
  const wall = await wallPoint(page, 'e6h');
  await page.mouse.move(wall.x, wall.y);
  const preview = page.locator('.quoridor-wall.preview[data-preview-wall="e6h"]');
  await preview.waitFor();
  const previewWidth = await preview.evaluate(rect => (rect as SVGGraphicsElement).getBBox().width);
  assert.match(await page.locator('.scoreboard .turn').innerText(), /→/);
  await page.screenshot({ path: 'shots/quoridor/desk-wall-preview.png' });
  await page.mouse.click(wall.x, wall.y);
  const placed = page.locator('.quoridor-wall[data-wall="e6h"]');
  await placed.waitFor();
  assert.equal(await placed.evaluate(rect => (rect as SVGGraphicsElement).getBBox().width), previewWidth,
    'A committed wall retains the preview width');
  assert.match(await page.locator('.quoridor-stock').first().getAttribute('aria-label') ?? '', /9/);
  await page.locator('.lang-switch').click();
  await page.locator('.quoridor-wall-name').filter({ hasText: 'e6 横' }).waitFor();
  await page.locator('.lang-switch').click();
  await page.locator('.quoridor-wall-name').filter({ hasText: 'e6h' }).waitFor();
  await page.mouse.move(wall.x + 30, wall.y + 30);
  await page.mouse.move(wall.x, wall.y);
  await page.locator('.quoridor-wall.invalid[data-preview-wall="e6h"]').waitFor();
  assert.match(await page.locator('.scoreboard .turn').innerText(), /交叉|cross/i);
  await page.screenshot({ path: 'shots/quoridor/desk-wall-invalid.png' });
  await page.mouse.click(wall.x, wall.y);
  assert.equal(await page.locator('.quoridor-wall[data-wall]').count(), 1);

  const touch = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  touch.on('request', request => { if (request.url().endsWith('.onnx')) models.add(request.url()); });
  await touch.goto(base + '#/quoridor/pvp');
  await touch.locator('.quoridor-grid').waitFor();
  const mobileWall = await wallPoint(touch, 'e6h');
  await touch.touchscreen.tap(mobileWall.x, mobileWall.y);
  await touch.locator('.quoridor-wall-bar').waitFor();
  assert.equal(await touch.locator('.quoridor-wall[data-wall]').count(), 0);
  await touch.locator('.quoridor-wall-bar .primary').tap();
  await touch.locator('.quoridor-wall[data-wall="e6h"]').waitFor();

  await page.reload();
  await move(page, 'd9');
  const landed = await page.locator(`.quoridor-cell[data-square="${parseAction('d9')}"]`).boundingBox();
  const adjacent = await page.locator(`.quoridor-cell[data-square="${parseAction('e9')}"]`).boundingBox();
  assert.ok(landed && adjacent && Math.abs(landed.width - adjacent.width) < 1 &&
    Math.abs(landed.height - adjacent.height) < 1, 'The latest move retains the full square');
  for (const square of ['f1', 'd8', 'f2', 'd7', 'f3', 'd6', 'f4',
    'd5', 'f5', 'd4', 'f6', 'd3', 'f7', 'd2', 'f8', 'd1']) await move(page, square);
  const dialog = page.getByRole('dialog', { name: /黑方获胜|Black wins/ });
  await dialog.waitFor();
  await dialog.locator('button').filter({ hasText: /查看|View/ }).click();
  await page.getByRole('button', { name: /悔棋|Undo/ }).click();
  assert.equal(await page.getByRole('dialog').count(), 0);
  await page.goto(base + '#/quoridor/learn');
  await page.locator('.quoridor-rule-example').first().waitFor();
  assert.equal(await page.locator('.quoridor-rule-example').count(), 4);
  await page.getByRole('tab', { name: /关于|About/ }).click();
  await page.locator('.quoridor-architecture').waitFor();
  assert.match(await page.locator('.facts').innerText(), /631,010|631，010/);
  await page.screenshot({ path: 'shots/quoridor/desk-about.png', fullPage: true });
  assert.equal(models.size, 0, 'local two-player play must not request model files');
  console.log('Quoridor hub, mouse walls, touch confirmation, PvP finish/undo, and rules/about verified');
} finally {
  await browser.close();
}
