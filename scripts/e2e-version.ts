import assert from 'node:assert/strict';
import { cpSync, createReadStream, existsSync, mkdtempSync, mkdirSync, readFileSync, appendFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, extname, join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { build } from 'vite';

const shots = resolve('shots');
mkdirSync(shots, { recursive: true });
const scratch = mkdtempSync(join(shots, 'cache-version-'));
const changedPublic = join(scratch, 'public');
const changedDist = join(scratch, 'dist');
const initialDist = resolve('dist');
const mount = '/cache-version/';
const mime: Record<string, string> = {
  '.html': 'text/html', '.js': 'application/javascript', '.mjs': 'application/javascript', '.json': 'application/json',
  '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.wasm': 'application/wasm',
};
const enginePaths = new Map<string, number>();
let active = initialDist;
const server = createServer((request, response) => {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname;
  if (!path.startsWith(mount)) { response.writeHead(404).end(); return; }
  const relative = path.slice(mount.length) || 'index.html';
  const file = resolve(active, relative);
  if (!file.startsWith(active + (process.platform === 'win32' ? '\\' : '/')) || !existsSync(file)) {
    response.writeHead(404).end();
    return;
  }
  if (/^(models|ort)\//.test(relative)) enginePaths.set(relative, (enginePaths.get(relative) ?? 0) + 1);
  response.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
  createReadStream(file).pipe(response);
});
const manifest = (root: string) => JSON.parse(readFileSync(join(root, 'engine-manifest.json'), 'utf8'));

try {
  cpSync('public', changedPublic, { recursive: true });
  // Append a valid ONNX metadata_props entry so the model remains usable and its bytes change.
  appendFileSync(join(changedPublic, 'models/model.onnx'), Buffer.from([0x72, 0x06, 0x0a, 0x01, 0x78, 0x12, 0x01, 0x31]));
  await build({ publicDir: changedPublic, build: { outDir: changedDist }, logLevel: 'silent' });
  const old = manifest(initialDist);
  const updated = manifest(changedDist);
  assert.notEqual(old.files['models/model.onnx'].hash, updated.files['models/model.onnx'].hash);
  assert.notEqual(old.version, updated.version);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + mount;
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage({ locale: 'en-US' });
    await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
    const ready = page.getByText('Engine ready');
    const engineCacheKeys = () => page.evaluate(async () => (await caches.keys()).filter(name => name.includes(':engine-')));
    await page.goto(url);
    await ready.waitFor({ timeout: 60000 });
    assert.deepEqual(await engineCacheKeys(), ['reversi:' + url + ':engine-' + old.version]);
    assert.equal(enginePaths.get('models/model.onnx'), 1);
    assert.equal(enginePaths.get('ort/ort-wasm-simd-threaded.wasm'), 1);
    await page.reload();
    await ready.waitFor();
    assert.equal(enginePaths.get('models/model.onnx'), 1);
    assert.equal(enginePaths.get('ort/ort-wasm-simd-threaded.wasm'), 1);
    active = changedDist;
    await page.reload();
    await ready.waitFor();
    assert.deepEqual(await engineCacheKeys(), ['reversi:' + url + ':engine-' + updated.version]);
    assert.equal(enginePaths.get('models/model.onnx'), 2);
    await page.context().setOffline(true);
    await page.reload();
    await ready.waitFor();
    assert.equal(enginePaths.get('models/model.onnx'), 2);
  } finally {
    await browser.close();
  }
  console.log('Warm engine cache, version replacement and offline loading passed');
} finally {
  server.close();
  assert.equal(dirname(scratch), shots);
  rmSync(scratch, { recursive: true, force: true });
}
