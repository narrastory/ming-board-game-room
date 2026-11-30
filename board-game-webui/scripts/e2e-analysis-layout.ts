import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { HUB_SAMPLES } from '../src/pages/hub-samples';

const browser = await chromium.launch({ channel: 'chrome' });
const base = process.argv[2] ?? 'http://localhost:4173/';
const records = { ...HUB_SAMPLES, gomoku: 'H8 I9 G7 J10 I8' };

try {
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await context.addInitScript(`(() => {
    const NativeWorker = window.Worker;
    const pending = [];
    let blocked = true;
    window.Worker = new Proxy(NativeWorker, {
      construct(WorkerClass, [url, options]) {
        const worker = new WorkerClass(url, options);
        worker.addEventListener('message', event => {
          if (!blocked || !['progress', 'result'].includes(event.data?.type)) return;
          event.stopImmediatePropagation();
          pending.push(() => worker.dispatchEvent(new MessageEvent('message', { data: event.data })));
        });
        return worker;
      },
    });
    Object.assign(window, { releaseSearchResults: () => {
      blocked = false;
      pending.splice(0).forEach(deliver => deliver());
    } });
  })();`);

  for (const [game, record] of Object.entries(records)) {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.goto(base + '#/' + game + '/analysis');
      assert.deepEqual(errors, [], game + ' test setup rendered without errors');
      const panel = page.locator('.analysis-candidates');
      const candidates = panel.locator('.candidate-window');
      await panel.waitFor();
      await page.evaluate(() => document.fonts.ready);
      const measure = () => panel.evaluate(section => {
        const list = section.querySelector('.candidate-window')!.getBoundingClientRect();
        const trend = section.nextElementSibling!.getBoundingClientRect();
        return { panel: section.getBoundingClientRect().height, list: list.height, trend: trend.top + window.scrollY };
      });
      const opening = await measure();

      await page.getByRole('button', { name: 'Import', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Paste a game record').fill(record);
      await dialog.getByRole('button', { name: 'Import', exact: true }).click();
      await candidates.getByText('Waiting for analysis', { exact: true }).waitFor();
      const waiting = await measure();

      await page.evaluate(() => (window as Window & { releaseSearchResults: () => void }).releaseSearchResults());
      const expand = panel.getByRole('button', { name: /^Show all \d+ moves$/ });
      await expand.waitFor({ timeout: 60000 });
      assert.deepEqual(await measure(), waiting, game + ' reserved the same space while waiting for candidates');
      await expand.click();
      assert.deepEqual(await measure(), waiting, game + ' keeps the trend in place when showing all candidates');
      if (game === 'gomoku') assert.deepEqual(opening, waiting, 'Gomoku keeps its sidebar height when leaving the opening guide');
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
  console.log('All four candidate panels keep their height from pending through expanded results');
} finally {
  await browser.close();
}
