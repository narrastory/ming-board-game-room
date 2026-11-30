import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// Four checkerboard rows give enough history entries without any five-in-a-row.
const points = Array.from({ length: 60 }, (_, i) => i);
const black = points.filter(i => (Math.floor(i / 15) + i % 15) % 2 === 0);
const white = points.filter(i => !black.includes(i));
await mkdir('shots/gomoku', { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const context = await browser.newContext({ locale: 'en-US', reducedMotion: 'reduce', viewport: { width: 1280, height: 720 } });
  // The main Gomoku suite exercises the live model. Script the AI here so long games are reproducible.
  await context.addInitScript(replies => {
    window.Worker = class {
      onmessage?: (event: MessageEvent) => void;
      postMessage(message: { type: string; id: number; game: number[] }) {
        queueMicrotask(() => {
          if (message.type === 'init') this.onmessage?.(new MessageEvent('message', { data: { type: 'ready', threads: 1 } }));
          if (message.type === 'search') this.onmessage?.(new MessageEvent('message', { data: {
            type: 'result', id: message.id, info: {
              best: replies[Math.floor(message.game.length / 2)], moves: [], visits: 0, value: 0, solved: false, elapsedMs: 0,
            },
          } }));
        });
      }
      terminate() {}
    } as unknown as typeof Worker;
  }, white);
  const page = await context.newPage();
  const base = process.argv[2] ?? 'http://localhost:4173/';
  await page.goto(base + '#/gomoku/ai');
  await page.waitForFunction(() => crossOriginIsolated);
  await page.getByRole('heading', { name: 'Play vs AI', level: 1 }).waitFor();
  await page.locator('.gomoku-ai-page .loading').waitFor({ state: 'hidden' });

  for (const [width, height] of [[1280, 720], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await page.getByRole('button', { name: 'New game', exact: true }).click();
    const measure = () => page.evaluate(() => {
      const button = document.querySelector('.gomoku-page .side > .btn-row')!;
      const board = document.querySelector('.gomoku-grid')!.getBoundingClientRect();
      const root = document.documentElement;
      return { height: root.scrollHeight, width: root.clientWidth, buttonY: button.getBoundingClientRect().bottom, x: board.x, y: board.y, size: board.width };
    });
    const opening = await measure();
    const historySection = page.locator('.gomoku-history');
    const openingHistoryHeight = await historySection.evaluate(section => section.clientHeight);
    const history = page.locator('.gomoku-record');
    for (const [index, square] of black.slice(0, 27).entries()) {
      await page.locator(`.gomoku-grid [data-point="${square}"]`).click();
      await page.locator(`[data-point="${white[index]}"][data-stone="2"]`).waitFor();
      if (index === 2) {
        assert.ok(await history.evaluate(list => list.scrollHeight <= list.clientHeight + 1),
          'Six moves should fit without clipping the first row');
        assert.ok(await historySection.evaluate(section => section.clientHeight) > openingHistoryHeight);
        await page.screenshot({ path: `shots/gomoku/review-ai-${width}x${height}.png` });
        await page.getByRole('button', { name: 'Adjust', exact: true }).click();
        await page.getByRole('radiogroup', { name: 'You play' }).waitFor();
        const expanded = await measure();
        assert.equal(expanded.height, height, 'Expanded settings should stay inside the desktop frame');
        assert.ok(expanded.buttonY <= height);
        await page.getByRole('button', { name: 'Done', exact: true }).click();
      }
    }
    const full = await measure();
    assert.deepEqual(full, opening, `History must leave the layout stable at ${width}×${height}`);
    assert.equal(full.height, height);
    assert.ok(full.buttonY <= height);

    assert.ok(await history.evaluate(list => list.scrollHeight > list.clientHeight));
    assert.ok(await history.evaluate(list => list.scrollHeight - list.clientHeight - list.scrollTop < 2));
    await history.evaluate(list => { list.scrollTop = 0; });
    await history.hover();
    await page.mouse.wheel(0, 120);
    await page.waitForFunction(() => document.querySelector('.gomoku-record')!.scrollTop > 0);
    assert.equal(await page.evaluate(() => window.scrollY), 0);
  }
  console.log('Long Gomoku AI histories scroll inside the move list on both desktop sizes');
} finally {
  await browser.close();
}
