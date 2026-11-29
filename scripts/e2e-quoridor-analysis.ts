import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { actionName } from '../src/quoridor/actions';

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true, args: ['--disable-webgpu'],
});
try {
  const context = await browser.newContext({ locale: 'en-US', permissions: ['clipboard-read', 'clipboard-write'] });
  await context.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
  const page = await context.newPage();
  await page.goto(process.argv[2] + '#/quoridor/analysis');
  await page.getByRole('button', { name: /导入|Import/i }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('textarea').fill('1. e8 e2 2. e6h d2');
  await dialog.getByRole('button', { name: /导入|Import/i }).click();
  await page.waitForFunction(() => /512\s*\/\s*512/.test(document.querySelector('.quoridor-visit-progress')?.textContent ?? ''));
  const odds = await page.locator('.quoridor-odds strong').allTextContents();
  assert.equal(odds.map(value => parseInt(value, 10)).reduce((sum, value) => sum + value), 100);
  const lead = page.locator('#quoridor-candidates li.top');
  assert.equal(await lead.locator('.cand-value span').innerText(), odds[0]);
  const action = Number(await lead.getAttribute('data-move'));
  await lead.hover();
  assert.equal(await page.locator('.quoridor-overlay [data-mark]').count(), 1);
  await lead.locator('button').click();
  await page.waitForFunction(() => document.querySelectorAll('.quoridor-record .move-link').length === 5);
  await page.getByRole('button', { name: /复制|Copy/i }).first().click();
  await page.waitForFunction(async expected => (await navigator.clipboard.readText()) === expected, 'e8 e2 e6h d2 ' + actionName(action));
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.locator('.quoridor-record .move-link[aria-current="step"]').innerText(), 'd2');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('.quoridor-record .move-link[aria-current="step"]').count(), 1);
  console.log('Quoridor analysis import, visits, two-sided odds, candidate hover and play, clipboard, and history verified');
} finally {
  await browser.close();
}
