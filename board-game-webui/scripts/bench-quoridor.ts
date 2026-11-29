import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

interface Fixture {
  moves: number[];
  states: number[];
  distances: string;
  policy: [number, number][];
  wdl: number[];
}

const batches = [1, 2, 4, 8, 16, 32, 64];
const { positions } = JSON.parse(await readFile(new URL('./fixtures/quoridor-model.json', import.meta.url), 'utf8')) as { positions: Fixture[] };
const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, clearScreen: false });
await server.listen();
try {
  const base = server.resolvedUrls?.local[0];
  if (!base) throw new Error('No local Vite URL');
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: !process.argv.includes('--headed'),
    args: ['--enable-unsafe-webgpu', '--use-angle=d3d11'],
  });
  try {
    const rows = [];
    for (const backend of ['wasm1', 'wasm4', 'webgpu']) {
      const page = await browser.newPage();
      try {
        if (backend === 'wasm1') {
          await page.addInitScript(() => Object.defineProperty(globalThis, 'crossOriginIsolated', { value: false }));
        }
        page.on('console', message => {
          if (message.type() === 'warning' || message.type() === 'error') console.warn(message.text());
        });
        await page.goto(base);
        const report = await page.evaluate(async ({ base, positions, batches, backend }) => {
          const { OrtRuntime } = await import(new URL('src/engine/runtime.ts', base).href);
          const runtime = await OrtRuntime.load(base + 'models/ming-quoridor-v1.onnx', backend === 'webgpu', base + 'ort/', 1);
          const result = [];
          for (const batch of batches) {
            const input = new Float32Array(batch * 7211);
            for (let i = 0; i < batch; i++) {
              const fixture = positions[i % positions.length];
              input.set(fixture.states, i * 7211);
              input.set([...fixture.distances].map(value => parseInt(value, 26)), i * 7211 + 650);
            }
            await runtime.run(input, [batch, 7211]);
            await runtime.run(input, [batch, 7211]);
            const actual = await runtime.run(input, [batch, 7211]);
            if (backend === 'webgpu' && !runtime.hasGpu) return null;
            if (actual.policy.data.length !== batch * 209 || actual.wdl.data.length !== batch * 3) {
              throw new Error('Invalid Quoridor model output shape');
            }
            for (let i = 0; i < batch; i++) {
              const fixture = positions[i % positions.length];
              for (const [action, logit] of fixture.policy) {
                if (!(Math.abs(actual.policy.data[i * 209 + action] - logit) <= 1e-4)) {
                  throw new Error(`Policy mismatch at batch ${batch}, action ${action}`);
                }
              }
              for (let k = 0; k < 3; k++) {
                if (!(Math.abs(actual.wdl.data[i * 3 + k] - fixture.wdl[k]) <= 1e-5)) {
                  throw new Error(`WDL mismatch at batch ${batch}`);
                }
              }
            }
            const times = [];
            for (let i = 0; i < 20; i++) {
              const start = performance.now();
              await runtime.run(input, [batch, 7211]);
              times.push(performance.now() - start);
            }
            times.sort((a, b) => a - b);
            const median = (times[9] + times[10]) / 2;
            result.push({
              backend: backend === 'webgpu' ? 'WebGPU' : `WASM (${runtime.threads} threads)`,
              batch, 'median ms': +median.toFixed(2), 'positions/s': Math.round(batch * 1000 / median),
            });
          }
          return result;
        }, { base, positions, batches, backend });
        if (report) rows.push(...report);
        else console.warn('WebGPU unavailable or fell back to WASM');
      } finally {
        await page.close();
      }
    }
    console.table(rows);
    if (process.argv.includes('--encode')) {
      const { encode, position } = await import('../src/quoridor/board');
      const boards = positions.map(f => position(f.moves));
      const started = performance.now();
      encode(boards);
      console.log(`Encoding, including cold distance tables: ${((performance.now() - started) / boards.length).toFixed(3)} ms/position`);
    }
    if (!rows.some(row => row.backend === 'WebGPU')) process.exitCode = 1;
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
