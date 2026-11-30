import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({
  channel: 'chrome', args: ['--disable-webgpu'],
});
try {
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 },
    reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
  const page = await context.newPage();
  const requests = new Set<string>();
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.endsWith('.onnx')) requests.add(url.pathname.split('/').at(-1)!);
  });
  const base = process.argv[2] ?? 'http://localhost:4173/';
  await page.goto(base + '#/quoridor/ai');
  await page.locator('.scoreboard [aria-live="polite"]').filter({ hasText: 'Your move' }).waitFor();
  const sideChoice = page.getByRole('radiogroup', { name: 'You play' });
  await sideChoice.waitFor();
  await page.getByRole('radio', { name: /执白|White \(second\)/ }).click();
  await page.waitForFunction(() => document.querySelectorAll('.quoridor-record tbody .move-link').length === 1);
  await sideChoice.waitFor({ state: 'hidden' });
  await page.getByText('White · Medium · 3 s per move').waitFor();
  assert.equal(await page.locator('.side .btn.primary').count(), 0);
  assert.equal(await page.locator('.quoridor-ranks span').first().innerText(), '9');
  const turnOne = await page.locator('.quoridor-record tbody .move-link').first().innerText();
  await page.locator('.quoridor-cell[aria-disabled="false"]').first().click();
  await page.waitForFunction(() => document.querySelectorAll('.quoridor-record tbody .move-link').length === 3);
  const record = page.locator('.quoridor-record');
  const collapsed = await record.boundingBox();
  await page.getByRole('button', { name: 'Adjust' }).click();
  await sideChoice.waitFor();
  await page.getByText("Strength and time apply from the AI's next move; switching sides starts a new game.").waitFor();
  assert.ok(await record.evaluate(list => {
    const header = list.querySelector('thead');
    const row = list.querySelector('tbody tr');
    return !!header && !!row && list.scrollHeight > list.clientHeight &&
      list.clientHeight >= header.offsetHeight + row.offsetHeight;
  }), 'The 720px-tall desktop frame allows the history to scroll and shows a complete round');
  const expanded = await record.boundingBox();
  assert.ok(collapsed && expanded && collapsed.height > expanded.height, 'Collapsing settings frees space for game history');
  await page.getByRole('button', { name: 'Done' }).click();
  await sideChoice.waitFor({ state: 'hidden' });
  assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1));
  await page.screenshot({ path: 'shots/quoridor/laptop-ai-history.png', animations: 'disabled' });
  await page.getByRole('button', { name: /悔棋|Undo/ }).click();
  await page.waitForFunction(() => document.querySelectorAll('.quoridor-record tbody .move-link').length === 1);
  assert.equal(await page.locator('.quoridor-record tbody .move-link').first().innerText(), turnOne);
  assert.deepEqual([...requests], ['ming-quoridor-v1.onnx']);
  console.log('Quoridor WASM AI opens as Black, replies to a human move and undoes one full exchange');
} finally {
  await browser.close();
}
