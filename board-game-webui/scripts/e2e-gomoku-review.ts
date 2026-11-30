import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

interface SearchTrace {
  id: number;
  game: number[];
  opts: { sims: number; timeMs: number; rootVisitLimit?: number; includePolicy?: boolean };
  result?: { visits: number; elapsedMs: number };
  progress: number[];
  stopped?: boolean;
}
interface Trace { requests: SearchTrace[]; terminated: number }
type TestWindow = Window & { gomokuTrace: Trace };

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const context = await browser.newContext({ locale: 'en-US' });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'gpu', { value: undefined });
    const trace: Trace = { requests: [], terminated: 0 };
    (window as TestWindow).gomokuTrace = trace;
    const gomokuWorkers = new WeakSet<Worker>();
    const post = Worker.prototype.postMessage, terminate = Worker.prototype.terminate;
    Worker.prototype.postMessage = function (...args: Parameters<typeof post>) {
      const message = args[0];
      if (message.type === 'init' && message.modelUrl?.endsWith('/ming-gomoku-v1.onnx')) {
        gomokuWorkers.add(this);
        this.addEventListener('message', ({ data }) => {
          const entry = trace.requests.findLast(row => row.id === data.id);
          if (entry && data.type === 'progress') entry.progress.push(data.info.visits);
          if (entry && data.type === 'result') entry.result = {
            visits: data.info.visits, elapsedMs: data.info.elapsedMs,
          };
        });
      }
      if (gomokuWorkers.has(this) && message.type === 'search') {
        trace.requests.push({ id: message.id, game: message.game, opts: message.opts, progress: [] });
      }
      if (gomokuWorkers.has(this) && message.type === 'stop') {
        const entry = trace.requests.findLast(row => row.id === message.id);
        if (entry) entry.stopped = true;
      }
      Reflect.apply(post, this, args);
    };
    Worker.prototype.terminate = function () {
      if (gomokuWorkers.has(this)) trace.terminated++;
      terminate.call(this);
    };
  });

  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const base = process.argv[2] ?? 'http://localhost:4173/';
  const trace = () => page.evaluate(() => (window as TestWindow).gomokuTrace);
  const cell = (square: string) => page.getByRole('button', { name: square, exact: true });
  const visits = (n: number, target: number) => page.getByText(`${n} / ${target} visits`, { exact: true });
  const whiteStones = (n: number) => page.waitForFunction(count =>
    document.querySelectorAll('[data-stone="2"]').length === count, n);
  const importMoves = async (moves: string) => {
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox').fill(moves);
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  };

  await page.goto(base + '#/gomoku/ai');
  await page.waitForFunction(() => crossOriginIsolated);
  await page.getByRole('heading', { name: 'Play vs AI', level: 1 }).waitFor();
  await page.locator('.gomoku-ai-page .loading').waitFor({ state: 'hidden' });
  await page.getByRole('radio', { name: 'Master', exact: true }).click();
  await cell('H8').click();
  await page.waitForFunction(() => (window as TestWindow).gomokuTrace.requests.length === 1);
  await page.locator('.turn[aria-live="polite"]').getByText('The AI is thinking…').waitFor();
  await page.getByRole('button', { name: 'Adjust', exact: true }).click();
  await page.getByRole('slider').press('Home');
  await page.getByRole('radio', { name: 'Beginner', exact: true }).click();
  await whiteStones(1);

  const [master] = (await trace()).requests;
  assert.equal(master.opts.sims, Infinity);
  assert.equal(master.opts.timeMs, 3000);
  assert.equal(master.stopped, undefined);
  assert.ok(master.result && master.result.elapsedMs >= 2950);
  assert.equal((await trace()).requests.length, 1);
  const waitStarted = performance.now();
  await cell('A1').click();
  await whiteStones(2);
  assert.ok(performance.now() - waitStarted >= 390);
  const beginner = (await trace()).requests[1];
  assert.equal(beginner.opts.sims, 4);
  assert.equal(beginner.opts.timeMs, 1000);
  assert.equal(beginner.opts.includePolicy, true);

  await page.goto(base + '#/gomoku/analysis');
  await page.getByText('Engine ready').waitFor();
  await page.getByRole('slider').press('Home');
  await page.getByRole('slider').press('ArrowRight');
  await importMoves('H8 I9');
  await visits(256, 256).waitFor();
  await page.getByRole('button', { name: 'Previous move' }).click();
  await visits(256, 256).waitFor();
  const completed = (await trace()).requests.length;
  await page.getByRole('button', { name: 'Next move' }).click();
  await visits(256, 256).waitFor();
  await page.getByRole('slider').press('Home');
  await visits(256, 128).waitFor();
  assert.equal((await trace()).requests.length, completed);

  await page.getByRole('slider').press('ArrowRight');
  await page.getByRole('slider').press('ArrowRight');
  await visits(384, 384).waitFor();
  const resumed = (await trace()).requests.at(-1)!;
  assert.equal(resumed.opts.rootVisitLimit, 384);
  assert.ok(resumed.progress[0] > 256);
  assert.equal(resumed.result?.visits, 384);

  await importMoves('H8 G8 I8 A1 J8 C1 K6 E1 K7 A3');
  await page.getByText('Proven outcome').waitFor();
  assert.equal(await page.locator('.candidates li.top .cand-sq').innerText(), 'K8');

  await page.goto(base + '#/');
  await page.waitForFunction(() => (window as TestWindow).gomokuTrace.terminated > 0);
  await page.goto(base + '#/gomoku/ai');
  await page.getByRole('heading', { name: 'Play vs AI', level: 1 }).waitFor();
  await page.locator('.gomoku-ai-page .loading').waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
  console.log(`Master completed ${master.result.visits} visits in ${Math.round(master.result.elapsedMs)} ms; settings applied on the next move; analysis retained and extended 256 visits to 384; VCF and worker release passed.`);
} finally {
  await browser.close();
}
