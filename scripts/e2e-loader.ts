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
  await page.goto(url);
  await page.getByRole('progressbar', { name: 'Loading the Ming-Reversi engine' }).waitFor();
  await page.waitForFunction(() => {
    const bar = document.querySelector<HTMLProgressElement>('progress');
    return bar && bar.value > 0 && bar.value < bar.max;
  });
  await page.screenshot({ path: 'shots/loading-1280.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'shots/loading-390.png' });
  await page.getByText('Engine ready').waitFor({ timeout: 60000 });
  assert.equal(await page.evaluate(() => crossOriginIsolated), true);
  assert.equal(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/sw.js')), true);
  assert.match(await page.locator('.engine-ready').innerText(), /CPU ×4/);
  const assets = await page.evaluate(async () => {
    const names = await caches.keys();
    const engine = await caches.open(names.find(name => name.includes(':engine-'))!);
    return (await engine.keys()).map(request => new URL(request.url).pathname);
  });
  assert.ok(assets.some(asset => asset.endsWith('/models/model.onnx')));
  assert.ok(assets.some(asset => asset.endsWith('/ort/ort-wasm-simd-threaded.wasm')));
  await cdp.send('Network.emulateNetworkConditions', {
    offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
  });
  await page.reload();
  await page.getByText('Engine ready').waitFor({ timeout: 30000 });
  assert.equal(await page.evaluate(() => crossOriginIsolated), true);
  assert.deepEqual(errors, []);
  console.log('Download progress, threaded WASM, engine cache and offline reload passed');
} finally {
  await browser.close();
}
