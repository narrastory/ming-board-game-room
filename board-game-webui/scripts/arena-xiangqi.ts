import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import type { ArenaEvent, ArenaFixture, Mode, Variant } from './xiangqi-arena-worker';

type Game = Extract<ArenaEvent, { type: 'game' }>;
type Puzzle = Extract<ArenaEvent, { type: 'puzzle' }>;
type Turn = Game['turns'][number];
const quick = process.argv.includes('--quick');
const preferGpu = !process.argv.includes('--wasm');
const destination = process.argv.slice(2).find(argument => !argument.startsWith('--'))
  ?? (quick ? 'shots/xiangqi/arena-smoke' : 'shots/xiangqi/arena');
await mkdir(destination, { recursive: true });
const progressFile = join(destination, 'events.jsonl');
await writeFile(progressFile, '', { flag: 'wx' });

const fixturePath = new URL('./fixtures/xiangqi-harness.json', import.meta.url);
const fixture = JSON.parse(await readFile(fixturePath, 'utf8')) as ArenaFixture;
assert.equal(new Set(fixture.opening_book.map(opening => opening.game_id)).size, 16);
assert.equal(new Set(fixture.positions.map(puzzle => puzzle.id)).size, 32);
assert.equal(fixture.nodes, 128);
assert.equal(fixture.time_ms, 80);
const weights = await readFile(new URL('../public/models/ming-xiangqi-v1.onnx', import.meta.url));
assert.equal(weights.byteLength, 11_983_558);
const sha256 = createHash('sha256').update(weights).digest('hex');
const games: Game[] = [];
const puzzles: Puzzle[] = [];
let backend: Extract<ArenaEvent, { type: 'backend' }> | undefined;
let pending = Promise.resolve();
const modes: Mode[] = ['nodes', 'time'];
const variants: Variant[] = ['tree_reuse', 'solver'];

function quantile(values: number[], p: number) {
  const sorted = values.slice().sort((a, b) => a - b);
  const at = (sorted.length - 1) * p;
  const start = sorted[Math.floor(at)], end = sorted[Math.ceil(at)];
  return Number((start + (end - start) * (at % 1)).toFixed(3));
}

function searchSummary(turns: Turn[]) {
  const summaries = turns.map(turn => turn.simulations);
  return {
    plies: turns.length, medianMs: quantile(turns.map(turn => turn.ms), 0.5), p95Ms: quantile(turns.map(turn => turn.ms), 0.95),
    medianSimulations: quantile(summaries, 0.5),
    medianNetworkEvaluations: quantile(turns.map(turn => turn.networkEvaluations), 0.5),
    medianDepth: quantile(turns.map(turn => turn.maxEvaluatedDepth), 0.5),
    medianInheritedVisits: quantile(turns.map(turn => turn.inheritedVisits), 0.5),
    medianTacticMs: quantile(turns.map(turn => turn.tacticMs), 0.5),
    p95TacticMs: quantile(turns.map(turn => turn.tacticMs), 0.95),
    checkingProofs: turns.filter(turn => turn.proofSource === 'checking_win').length,
    provenWins: turns.filter(turn => turn.proven === 1).length,
    repeatedEntries: turns.filter(turn => turn.nextRepeats > 0).length,
    repetitionOverrides: turns.filter(turn => turn.avoidedRepetition).length,
  };
}

function solverValue(game: Game): number {
  return game.outcome?.winner ? (game.outcome.winner === game.solverColor ? 1 : -1) : 0;
}

function pairedPValue(groups: number[]) {
  const observed = Math.abs(groups.reduce((sum, value) => sum + value, 0));
  let atLeastObserved = 0;
  for (let bits = 0; bits < 2 ** groups.length; bits++) {
    const total = groups.reduce((sum, group, index) => sum + (bits & 2 ** index ? group : -group), 0);
    if (Math.abs(total) >= observed) atLeastObserved++;
  }
  return atLeastObserved / 2 ** groups.length;
}

async function event(payload: ArenaEvent) {
  if (payload.type === 'backend') {
    backend = payload;
    console.log('Backend', backend);
  } else if (payload.type === 'puzzle') {
    puzzles.push(payload);
    if (puzzles.length % (quick ? 8 : 64) === 0) {
      const summary = variants.map(variant => puzzles.filter(row => row.mode === payload.mode && row.turn.variant === variant && row.hit).length);
      console.log('Tactics', payload.mode, variants.join('/'), summary.join('/'));
    }
  } else if (payload.type === 'game') {
    games.push(payload);
    const completed = games.filter(game => game.mode === payload.mode).length;
    console.log(payload.mode, completed + '/' + (quick ? 2 : 32), 'opening', payload.opening, 'solver', payload.solverColor,
      'plies', payload.turns.length, payload.outcome?.winner ?? '—', payload.outcome?.cause ?? 'ply_cap');
  }
  pending = pending.then(() => appendFile(progressFile, JSON.stringify(payload) + '\n'));
  await pending;
}

const server = await createServer({
  server: { host: '127.0.0.1', port: 0 },
  plugins: [{
    name: 'xiangqi-arena-page',
    configureServer(server) {
      server.middlewares.use('/_xiangqi_arena', (_request, response) => {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
        response.end('<!doctype html><html lang="en"><title>Xiangqi arena</title></html>');
      });
    },
  }],
});
await server.listen();
try {
  const base = server.resolvedUrls?.local[0];
  assert.ok(base);
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: !process.argv.includes('--headed'),
    args: ['--enable-unsafe-webgpu', '--use-angle=d3d11', '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
  });
  try {
    const page = await browser.newPage();
    await page.exposeFunction('reportXiangqiArena', event);
    await page.goto(base + '_xiangqi_arena');
    await page.evaluate(({ fixture, base, preferGpu, quick }) => new Promise<void>((resolve, reject) => {
      const worker = new Worker(new URL('scripts/xiangqi-arena-worker.ts?worker_file&type=module', base), { type: 'module' });
      const report = Reflect.get(window, 'reportXiangqiArena') as (event: ArenaEvent) => Promise<void>;
      let sent = Promise.resolve();
      worker.onmessage = ({ data }: MessageEvent<ArenaEvent>) => {
        sent = sent.then(() => report(data));
        void sent.then(() => {
          if (data.type === 'error' || data.type === 'done') {
            worker.terminate();
            if (data.type === 'error') reject(new Error(data.message));
            else resolve();
          }
        }, reject);
      };
      worker.onerror = ({ message, filename }) => { worker.terminate(); reject(new Error(message + ' (' + filename + ')')); };
      worker.postMessage({ fixture, model: base + 'models/ming-xiangqi-v1.onnx', ortBase: base + 'ort/', preferGpu, quick });
    }), { fixture, base, preferGpu, quick });
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}

assert.ok(backend);
assert.equal(backend.gpu, preferGpu);
const results = { modelBytes: weights.byteLength, sha256, backend, fixture: fixturePath.pathname, quick, comparisons: {} as Record<string, unknown> };
for (const mode of modes) {
  const modeGames = games.filter(game => game.mode === mode);
  const modePuzzles = puzzles.filter(puzzle => puzzle.mode === mode);
  assert.equal(modeGames.length, quick ? 2 : 32);
  assert.equal(modePuzzles.length, quick ? 8 : 64);
  const groups = [...new Set(modeGames.map(game => game.opening))].map(opening => {
    const pair = modeGames.filter(game => game.opening === opening);
    assert.deepEqual(pair.map(game => game.solverColor), ['red', 'black']);
    return pair.map(solverValue).reduce((sum, value) => sum + value, 0);
  });
  const wins = modeGames.filter(game => solverValue(game) === 1).length;
  const losses = modeGames.filter(game => solverValue(game) === -1).length;
  const cutoffs = modeGames.filter(game => !game.outcome).length;
  const draws = modeGames.length - wins - losses - cutoffs;
  results.comparisons[mode] = {
    budget: mode === 'time' ? fixture.time_ms + ' ms' : fixture.nodes + ' simulations',
    games: { wins, draws, losses, cutoffs, score: (wins + (draws + cutoffs) / 2) / modeGames.length, pairedP: pairedPValue(groups) },
    puzzles: Object.fromEntries(variants.map(variant => [variant, {
      cases: modePuzzles.filter(puzzle => puzzle.turn.variant === variant).length,
      hits: modePuzzles.filter(puzzle => puzzle.turn.variant === variant && puzzle.hit).length,
      ...searchSummary(modePuzzles.filter(puzzle => puzzle.turn.variant === variant).map(puzzle => puzzle.turn)),
    }])),
    search: Object.fromEntries(variants.map(variant =>
      [variant, searchSummary(modeGames.flatMap(game => game.turns.filter(turn => turn.variant === variant)))])),
  };
}
await writeFile(join(destination, 'results.json'), JSON.stringify(results, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify(results, null, 2));
