import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-webgpu'] });
try {
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 } });
  await context.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const url = process.argv[2] ?? 'http://localhost:4173/';
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 60, downloadThroughput: 2_000_000, uploadThroughput: 1_000_000,
  });
  await page.goto(url + '#/reversi/analysis');
  await page.getByRole('progressbar', { name: 'Loading the Ming-Reversi engine' }).waitFor();
  await page.waitForFunction(() => {
    const bar = document.querySelector('[role=progressbar]');
    const value = Number(bar?.getAttribute('aria-valuenow')), max = Number(bar?.getAttribute('aria-valuemax'));
    return value > 0 && value < max;
  });
  await page.screenshot({ path: 'shots/loading-1280.png' });
  const backend = page.getByText('CPU ×4', { exact: true });
  await backend.waitFor({ timeout: 60000 });
  assert.equal(await page.evaluate(() => crossOriginIsolated), true);
  assert.equal(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/sw.js')), true);
  const assets = await page.evaluate(async () => {
    const names = await caches.keys();
    const engine = await caches.open(names.find(name => name.includes(':engine-'))!);
    return (await engine.keys()).map(request => new URL(request.url).pathname);
  });
  assert.ok(assets.some(asset => asset.endsWith('/models/ming-reversi-h1.onnx')));
  assert.ok(assets.some(asset => asset.endsWith('/ort/ort-wasm-simd-threaded.wasm')));
  await context.setOffline(true);
  await page.reload();
  await backend.waitFor({ timeout: 10000 });
  assert.equal(await page.evaluate(() => crossOriginIsolated), true);
  await context.setOffline(false);
  await page.goto(url + '#/quoridor/analysis');
  await page.locator('.quoridor-analysis-engine .engine-ready').waitFor({ timeout: 60000 });
  const cachedQuoridor = await page.evaluate(async () => {
    for (const name of await caches.keys()) {
      if (!name.includes(':engine-')) continue;
      for (const request of await (await caches.open(name)).keys()) {
        if (new URL(request.url).pathname.endsWith('/models/ming-quoridor-v1.onnx')) return true;
      }
    }
    return false;
  });
  assert.ok(cachedQuoridor, 'Quoridor model is cached after its first load');
  await context.setOffline(true);
  await page.reload();
  await page.locator('.quoridor-analysis-engine .engine-ready').waitFor({ timeout: 10000 });
  await page.locator('.quoridor-overlay [data-mark]').first().waitFor({ timeout: 10000 });
  assert.deepEqual(errors, []);
  console.log('Download progress, threaded WASM, engine cache and offline reload passed for Reversi and Quoridor');
} finally {
  await browser.close();
}
