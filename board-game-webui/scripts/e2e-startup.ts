import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const mount = '/startup-check/';
let workerGate: Promise<void> | undefined;
const previewServer = await preview({
  base: mount,
  preview: { host: '127.0.0.1', port: 0, strictPort: true },
  plugins: [{
    name: 'delay-startup-service-worker',
    configurePreviewServer(server) {
      server.middlewares.use((request, _response, next) => {
        if (request.url?.split('?')[0] === mount + 'sw.js' && workerGate) {
          void workerGate.then(next);
        } else {
          next();
        }
      });
    },
  }],
});
const base = 'http://127.0.0.1:' + (previewServer.httpServer.address() as AddressInfo).port + mount;

try {
  const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-webgpu'] });
  try {
    for (const game of ['reversi', 'gomoku', 'xiangqi', 'quoridor']) {
      let releaseWorker!: () => void;
      workerGate = new Promise<void>(resolve => { releaseWorker = resolve; });
      const context = await browser.newContext({ locale: 'en-US' });
      try {
        await context.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
        const page = await context.newPage();
        await page.goto(base + '#/' + game + '/analysis');
        const backend = page.getByText('Single-threaded CPU', { exact: false });
        await backend.waitFor({ timeout: 30000 }).catch(async error => {
          throw new Error(game + ' did not reach the fallback engine: ' + (await page.locator('.main').innerText()).slice(0, 600), { cause: error });
        });
        const started = await page.evaluate(() => performance.timeOrigin);

        // The board is usable before the slow worker is allowed to finish installation.
        const lateNavigation = page.waitForEvent('framenavigated', {
          predicate: frame => frame === page.mainFrame(), timeout: 3000,
        }).then(() => true, () => false);
        releaseWorker();
        await page.waitForFunction(() => navigator.serviceWorker?.controller?.state === 'activated');
        assert.equal(await lateNavigation, false, game + ' must not reload after its engine is ready');
        assert.equal(await page.evaluate(() => performance.timeOrigin), started);
        assert.ok(await backend.isVisible());
      } finally {
        releaseWorker();
        workerGate = undefined;
        await context.close();
      }
    }

    const page = await browser.newPage({ locale: 'en-US' });
    await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector('.shell')) return;
        const key = 'startup-test-app-mounts';
        sessionStorage.setItem(key, String(Number(sessionStorage.getItem(key)) + 1));
        observer.disconnect();
      });
      observer.observe(document, { childList: true, subtree: true });
    });
    await page.goto(base + '#/reversi/analysis');
    await page.getByText(/CPU ×\d/).waitFor({ timeout: 60000 });
    assert.equal(await page.evaluate(() => crossOriginIsolated), true);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('startup-test-app-mounts')), '1',
      'the game UI mounts once, after isolation is ready');
    console.log('Cold startup mounts once and late service workers keep all four running boards open');
  } finally {
    await browser.close();
  }
} finally {
  await previewServer.close();
}
