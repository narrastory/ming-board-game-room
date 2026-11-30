import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright-core';
import { actionName, parseAction } from '../src/quoridor/actions';

const browser = await chromium.launch({
  channel: 'chrome', args: ['--disable-webgpu'],
});
try {
  const context = await browser.newContext({ locale: 'en-US', permissions: ['clipboard-read', 'clipboard-write'] });
  await context.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
  const page = await context.newPage();
  const base = process.argv[2] ?? 'http://localhost:4173/';
  await page.goto(base + '#/quoridor/analysis');
  const nav = page.locator('.navigator');
  await nav.getByText('Start', { exact: true }).waitFor();
  await page.getByRole('heading', { name: 'Win rate', exact: true }).waitFor();
  await page.getByText('The trend appears after a couple of moves').waitFor();
  assert.equal(await nav.locator('.navigator-end button').getAttribute('title'), 'Flip board');
  await page.getByRole('button', { name: /导入|Import/i }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Paste a game record').fill('1. e8 e2 2. e6h d2');
  assert.equal(await dialog.locator('textarea').getAttribute('placeholder'), 'e8 e2 e6h d2');
  assert.equal(await dialog.getByRole('button', { name: 'Cancel' }).count(), 1);
  await dialog.getByRole('button', { name: /导入|Import/i }).click();
  await page.waitForFunction(() => /512\s*\/\s*512/.test(document.querySelector('.quoridor-visit-progress')?.textContent ?? ''));
  const odds = await page.locator('.quoridor-odds strong').allTextContents();
  assert.equal(odds.map(value => parseInt(value, 10)).reduce((sum, value) => sum + value), 100);
  const lead = page.locator('#quoridor-candidates li.top');
  const counts = (await page.locator('#quoridor-candidates li').allTextContents())
    .flatMap(line => Array.from(line.matchAll(/(\d+) searches/g), match => Number(match[1])));
  assert.ok(counts.length >= 2 && counts.every((count, index) => index === 0 || count <= counts[index - 1]));
  assert.ok(await lead.locator('.cand-line').getAttribute('title'));
  const action = Number(await lead.getAttribute('data-move'));
  await lead.hover();
  assert.equal(await page.locator('.quoridor-overlay [data-mark]').count(), 1);
  const mark = page.locator('.quoridor-overlay [data-mark]');
  assert.match(await mark.locator('text').textContent() ?? '', /^\d+%$/);
  await lead.locator('button').click();
  await page.waitForFunction(() => document.querySelectorAll('.quoridor-record .move-link').length === 5);
  await page.getByRole('button', { name: /复制|Copy/i }).first().click();
  await page.waitForFunction(async expected => (await navigator.clipboard.readText()) === expected, 'e8 e2 e6h d2 ' + actionName(action));
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.locator('.quoridor-record .move-link[aria-current="step"]').innerText(), 'd2');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('.quoridor-record .move-link[aria-current="step"]').count(), 1);
  await page.keyboard.press('Home');
  await nav.getByText('Start · 5 moves').waitFor();
  await page.keyboard.press('End');
  await nav.getByText(/5\s*\/\s*5/).waitFor();

  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await dialog.getByLabel('Paste a game record').fill('d9 f1 d8 f2 d7 f3 d6 f4 d5 f5');
  await dialog.getByRole('button', { name: /导入|Import/i }).click();
  const record = page.locator('.quoridor-record .move-link');
  await record.nth(4).click();
  await moveFromHistory(page, 'f3');
  await nav.getByText(/6\s*\/\s*10/).waitFor();
  await record.nth(4).click();
  const candidate = page.locator(`.candidate-window:not([inert]) #quoridor-candidates li:not([data-move="${parseAction('f3')}"]) button`).first();
  await candidate.focus();
  await candidate.press('Enter');
  await nav.getByText(/6\s*\/\s*6/).waitFor();
  const toast = page.locator('.board-toast').filter({ hasText: 'the 5 later moves were removed' });
  await toast.getByRole('button', { name: 'Undo' }).click();
  await nav.getByText(/5\s*\/\s*10/).waitFor();
  assert.equal(await record.nth(9).innerText(), 'f5');

  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await dialog.getByLabel('Paste a game record').fill('d9 f1 d8 f2 d7 f3 d6 f4 d5 f5 d4 f6 d3 f7 d2 f8');
  await dialog.getByRole('button', { name: /导入|Import/i }).click();
  await page.locator('.quoridor-pill-text').filter({ hasText: '100%' }).waitFor();
  assert.equal(await page.locator('#quoridor-candidates .cand-proven').count(), 1);
  assert.equal(await page.locator('#quoridor-candidates .cand-stat-track').count(), 0);
  for (const [width, height] of [[1280, 720], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    assert.ok(await mark.evaluate(group => {
      const text = group.querySelector('text')!.getBBox();
      const pill = group.querySelector('rect.quoridor-pill')!.getBBox();
      return text.x >= pill.x && text.x + text.width <= pill.x + pill.width;
    }), 'The four-character win rate fits inside the board marker at ' + width + '×' + height);
  }
  console.log('Quoridor analysis import, visits, win-rate marker fit, candidate play, clipboard, history and branch undo verified');
} finally {
  await browser.close();
}

async function moveFromHistory(page: Page, name: string) {
  await page.locator(`.quoridor-cell[data-square="${parseAction(name)}"]`).click();
}
