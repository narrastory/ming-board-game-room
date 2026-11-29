import { readdirSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { chromium, type Page } from 'playwright-core';
import { preview } from 'vite';
import { BLACK, WHITE, counts, gameLegal, initialGame, isTerminal, play } from '../src/engine/board';
import { chooseMove, levelOptions } from '../src/engine/levels';
import type { SearchInfo } from '../src/engine/mcts';

const games = Number(process.argv[2] ?? 4);
if (!Number.isInteger(games) || games < 2) throw new Error('Supply a game count of at least two.');
const workerFile = readdirSync('dist/assets').find(name => /^worker-.*\.js$/.test(name));
if (!workerFile) throw new Error('Run npm run build first.');
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
const base = 'http://127.0.0.1:' + (server.httpServer.address() as AddressInfo).port + '/';

function randomSource(seed: number) {
  return () => ((seed = Math.imul(seed, 1664525) + 1013904223 | 0) >>> 0) / 4294967296;
}

async function initialize(page: Page) {
  await page.goto(base + '#/pvp');
  await page.getByRole('heading', { name: 'Two Players', exact: true }).waitFor();
  await page.waitForFunction(() => crossOriginIsolated);
  return page.evaluate(async ({ base, workerFile }) => {
    const harness = new Worker(base + 'assets/' + workerFile, { type: 'module' });
    const target = window as Window & { reversiBenchmark?: Worker };
    target.reversiBenchmark = harness;
    return new Promise<{ gpu: boolean; threads: number }>((resolve, reject) => {
      harness.onerror = event => reject(new Error(event.message));
      harness.onmessage = ({ data }) => {
        if (data.type === 'ready') resolve({ gpu: data.gpu, threads: data.threads });
        if (data.type === 'error') reject(new Error(data.message));
      };
      harness.postMessage({ type: 'init', modelUrl: base + 'models/ming-reversi-h1.onnx', ortBase: base + 'ort/', preferGpu: true });
    });
  }, { base, workerFile });
}

async function runGame(page: Page, gameNumber: number, gpu: boolean) {
  const color = gameNumber % 2 ? WHITE : BLACK;
  const opening = randomSource(Math.floor(gameNumber / 2) + 42);
  const random = randomSource(gameNumber + 100);
  let game = initialGame();
  for (let ply = 0; ply < 4; ply++) {
    const legal = gameLegal(game);
    game = play(game, legal[Math.floor(opening() * legal.length)]).game;
  }

  for (let ply = 0; !isTerminal(game); ply++) {
    const level = game.toPlay === color ? 'master' : 'beginner';
    const legal = gameLegal(game);
    const info = await page.evaluate(({ game, opts, id }) => {
      const target = window as Window & { reversiBenchmark?: Worker };
      const worker = target.reversiBenchmark!;
      return new Promise<SearchInfo>((resolve, reject) => {
        worker.onmessage = ({ data }) => {
          if (data.type === 'result' && data.id === id) resolve(data.info);
          if (data.type === 'error') reject(new Error(data.message));
        };
        worker.postMessage({ type: 'search', id, game, opts });
      });
    }, { game, opts: levelOptions(level, 1, gpu), id: ply + 1 });

    game = play(game, chooseMove(level, info, legal, random)).game;
  }
  const [black, white] = counts(game);
  const difference = (black - white) * color;
  console.log('Game ' + (gameNumber + 1) + ', Master as ' + (color === BLACK ? 'Black' : 'White') + ', ' + black + '–' + white);
  return Math.sign(difference);
}

try {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const pages = await Promise.all([0, 1].map(() => browser.newPage({ locale: 'en-US' })));
    const devices = await Promise.all(pages.map(initialize));
    console.log(devices.map(({ gpu, threads }) => (gpu ? 'WebGPU + ' : '') + 'CPU ×' + threads).join(', '));
    const outcomes = (await Promise.all(pages.map(async (page, i) => {
      const results = [];
      for (let n = i; n < games; n += pages.length) results.push(await runGame(page, n, devices[i].gpu));
      return results;
    }))).flat();
    const count = (result: number) => outcomes.filter(outcome => outcome === result).length;
    console.log('Master: ' + count(1) + ' wins, ' + count(0) + ' draws, ' + count(-1) + ' losses');
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
