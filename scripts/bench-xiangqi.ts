import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

interface ModelFixture {
  states: number[];
  policy: [action: number, logit: number][];
  wdl: number[];
}

const batches = [1, 4, 8, 16, 32, 64];
const samples = JSON.parse(
  await readFile(new URL('./fixtures/xiangqi-model.json', import.meta.url), 'utf8'),
).positions as ModelFixture[];
const server = await createServer({
  server: { host: '127.0.0.1', port: 0 },
  clearScreen: false,
});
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
    for (const preferGpu of [false, true]) {
      const page = await browser.newPage();
      try {
        page.on('console', message => {
          if (message.type() === 'warning' || message.type() === 'error') console.warn(message.text());
        });
        await page.goto(base);
        const report = await page.evaluate(async ({ base, samples, batches, preferGpu }) => {
          const moduleUrl = new URL('src/engine/runtime.ts', base).href;
          const { OrtRuntime } = await import(moduleUrl);
          const runtime = await OrtRuntime.load(
            base + 'models/ming-xiangqi-v1.onnx', preferGpu, base + 'ort/', 1,
          );
          if (preferGpu && !runtime.hasGpu) return null;

          const rows = [];
          for (const batch of batches) {
            const input = new Float32Array(batch * 1353);
            for (let i = 0; i < batch; i++) input.set(samples[i % samples.length].states, i * 1353);
            let result = await runtime.run(input, [batch, 1353]);
            for (let warmup = 0; warmup < 2; warmup++) result = await runtime.run(input, [batch, 1353]);
            if (preferGpu && !runtime.hasGpu) return null;
            if (result.policy.data.length !== batch * 2062 || result.wdl.data.length !== batch * 3) {
              throw new Error('Invalid policy or WDL shape');
            }
            for (let i = 0; i < batch; i++) {
              const fixture = samples[i % samples.length];
              for (const [index, expected] of fixture.policy) {
                if (!(Math.abs(result.policy.data[i * 2062 + index] - expected) <= 1e-3)) {
                  throw new Error('Policy mismatch at batch ' + batch + ', action ' + index);
                }
              }
              for (let index = 0; index < 3; index++) {
                if (!(Math.abs(result.wdl.data[i * 3 + index] - fixture.wdl[index]) <= 1e-4)) {
                  throw new Error('WDL mismatch at batch ' + batch);
                }
              }
            }

            const times = [];
            for (let count = 0; count < 20; count++) {
              const start = performance.now();
              await runtime.run(input, [batch, 1353]);
              times.push(performance.now() - start);
            }
            if (preferGpu && !runtime.hasGpu) return null;
            times.sort((a, b) => a - b);
            const median = (times[9] + times[10]) / 2;
            rows.push({
              backend: preferGpu ? 'WebGPU' : 'WASM (' + runtime.threads + ' threads)',
              batch,
              'median ms': +median.toFixed(2),
              'positions/s': Math.round(batch * 1000 / median),
            });
          }
          return rows;
        }, { base, samples, batches, preferGpu });
        if (report) rows.push(...report);
        else console.warn('WebGPU unavailable. Run with --headed or select a Chrome GPU adapter.');
      } finally {
        await page.close();
      }
    }
    console.table(rows);
    if (!rows.some(row => row.backend === 'WebGPU')) process.exitCode = 1;
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
