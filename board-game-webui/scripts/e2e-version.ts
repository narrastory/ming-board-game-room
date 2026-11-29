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
const runtime = 'ort/ort-wasm-simd-threaded';
let releaseRuntime!: () => void;
const runtimeGate = new Promise<void>(resolve => { releaseRuntime = resolve; });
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
  const send = () => {
    response.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
    createReadStream(file).pipe(response);
  };
  if (relative === runtime + '.wasm') void runtimeGate.then(send);
  else send();
});
const manifest = (root: string) => JSON.parse(readFileSync(join(root, 'engine-manifest.json'), 'utf8'));

try {
  cpSync('public', changedPublic, { recursive: true });
  // Append a valid ONNX metadata_props entry so the model remains usable and its bytes change.
  appendFileSync(join(changedPublic, 'models/ming-reversi-h1.onnx'), Buffer.from([0x72, 0x06, 0x0a, 0x01, 0x78, 0x12, 0x01, 0x31]));
  await build({ publicDir: changedPublic, build: { outDir: changedDist }, logLevel: 'silent' });
  const old = manifest(initialDist);
  const updated = manifest(changedDist);
  assert.notEqual(old.files['models/ming-reversi-h1.onnx'].hash, updated.files['models/ming-reversi-h1.onnx'].hash);
  assert.notEqual(old.version, updated.version);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + mount;
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage({ locale: 'en-US' });
    await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
    const reversiReady = page.getByRole('group', { name: 'Reversi board' }).locator('[data-legal]').first();
    const gomokuReady = page.getByText('Engine ready');
    const warming = page.waitForRequest(url + runtime + '.wasm', { timeout: 8000 });
    await page.goto(url);
    await page.getByRole('heading', { name: 'Board Game Room' }).waitFor();
    await warming;
    await page.goto(url + '#/reversi');
    await page.getByRole('button', { name: 'Play vs AI' }).waitFor();
    assert.equal(enginePaths.get('models/ming-reversi-h1.onnx'), undefined);
    assert.equal(enginePaths.get('models/ming-gomoku-v1.onnx'), undefined);
    const loadingModel = page.waitForRequest(url + 'models/ming-reversi-h1.onnx');
    await page.goto(url + '#/reversi/ai');
    await loadingModel;
    releaseRuntime();
    await reversiReady.waitFor({ timeout: 60000 });
    assert.equal(enginePaths.get('models/ming-reversi-h1.onnx'), 1);
    assert.equal(enginePaths.get('models/ming-gomoku-v1.onnx'), undefined);
    assert.equal(enginePaths.get(runtime + '.wasm'), 1);
    assert.equal(enginePaths.get(runtime + '.mjs'), 1);
    await page.goto(url + '#/gomoku/analysis');
    await gomokuReady.waitFor();
    assert.equal(enginePaths.get('models/ming-gomoku-v1.onnx'), 1);
    assert.equal(enginePaths.get(runtime + '.wasm'), 1);
    await page.goto(url + '#/reversi/ai');
    await page.reload();
    await reversiReady.waitFor();
    assert.equal(enginePaths.get('models/ming-reversi-h1.onnx'), 1);
    assert.equal(enginePaths.get(runtime + '.wasm'), 1);
    active = changedDist;
    await page.reload();
    await reversiReady.waitFor();
    assert.equal(enginePaths.get('models/ming-reversi-h1.onnx'), 2);
    assert.equal(enginePaths.get(runtime + '.wasm'), 1);
    assert.equal(enginePaths.get(runtime + '.mjs'), 1);
    await page.goto(url + '#/gomoku/analysis');
    await gomokuReady.waitFor();
    assert.equal(enginePaths.get('models/ming-gomoku-v1.onnx'), 1);
    await page.context().setOffline(true);
    await page.goto(url + '#/reversi/ai');
    await page.reload();
    await reversiReady.waitFor();
    assert.equal(enginePaths.get('models/ming-reversi-h1.onnx'), 2);

    const webGpu = await browser.newPage({ locale: 'en-US' });
    await webGpu.addInitScript(() => Object.defineProperty(navigator, 'gpu', {
      value: { requestAdapter: async () => ({}) },
    }));
    const gpuFiles = ['.asyncify.mjs', '.asyncify.wasm'].map(ext =>
      webGpu.waitForResponse(url + runtime + ext));
    await webGpu.goto(url);
    const responses = await Promise.all(gpuFiles);
    assert.ok(responses.every(response => response.ok()));
    assert.equal(enginePaths.get(runtime + '.wasm'), 1);
    assert.equal(enginePaths.get('models/ming-reversi-h1.onnx'), 2);
    assert.equal(enginePaths.get('models/ming-gomoku-v1.onnx'), 1);
  } finally {
    await browser.close();
  }
  console.log('Homepage CPU/WebGPU runtime selection, shared downloads, model updates and offline loading passed');
} finally {
  releaseRuntime();
  server.close();
  assert.equal(dirname(scratch), shots);
  rmSync(scratch, { recursive: true, force: true });
}
