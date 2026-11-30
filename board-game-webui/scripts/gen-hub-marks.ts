import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { HUB_SAMPLES } from '../src/pages/hub-samples';

type Game = keyof typeof HUB_SAMPLES;
type Side = 'black' | 'white' | 'red';
interface Candidate { move: number; label: string; visits: number }
interface GameResult {
  toMove: Side;
  best: number | null;
  candidates: Candidate[];
  visits: number;
  backend: string;
}

const models = {
  reversi: { file: 'ming-reversi-h1.onnx', marks: 4 },
  gomoku: { file: 'ming-gomoku-v1.onnx', marks: 4 },
  xiangqi: { file: 'ming-xiangqi-v1.onnx', marks: 3 },
  quoridor: { file: 'ming-quoridor-v1.onnx', marks: 3 },
};

const server = await createServer({ server: { host: '127.0.0.1', port: 0, strictPort: true }, clearScreen: false });
try {
  await server.listen();
  const base = server.resolvedUrls?.local[0];
  if (!base) throw new Error('No local Vite URL');
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  });
  try {
    const page = await browser.newPage();
    // Use an isolated same-origin document without loading the hub or its generated JSON.
    await page.goto(base + 'engine-manifest.json');
    const data = { generatedAt: new Date().toISOString().slice(0, 10) };
    for (const game of Object.keys(HUB_SAMPLES) as Game[]) {
      const record = HUB_SAMPLES[game];
      const model = models[game];
      const modelUrl = base + 'models/' + model.file;
      console.log(`Searching ${game} on CPU…`);
      const result: GameResult = await page.evaluate(async ({ base, game, record, modelUrl }) => {
        const { Engine } = await import(base + 'src/engine/client.ts') as typeof import('../src/engine/client');
        const cpu = {
          async search<Position, Info, Options>(position: Position, options: Options, worker?: Worker) {
            const engine = new Engine<Position, Info, Options>(modelUrl, false, worker);
            try {
              const backend = await engine.ready;
              if (engine.gpu) throw new Error(`${game} generation requires the CPU backend`);
              const info = await engine.search(position, options).promise;
              return { info, backend };
            } finally {
              engine.dispose();
            }
          },
        };
        if (game === 'reversi') {
          const { importRecord } = await import(base + 'src/game/state.ts') as typeof import('../src/game/state');
          const { BLACK } = await import(base + 'src/engine/board.ts') as typeof import('../src/engine/board');
          const analysis = await import(base + 'src/game/analysis.ts') as typeof import('../src/game/analysis');
          const parsed = importRecord(record);
          if (!('state' in parsed)) throw new Error(`Invalid Reversi record at ply ${parsed.error}`);
          const { game: position } = parsed.state.frames[parsed.state.cursor];
          const { info, backend } = await cpu.search<typeof position, import('../src/engine/mcts').SearchInfo, ReturnType<typeof analysis.analysisOptions>>(
            position, analysis.analysisOptions(analysis.ANALYSIS_VISITS, false, 1),
          );
          return {
            toMove: position.toPlay === BLACK ? 'black' : 'white', best: info.best, visits: info.rootVisits, backend,
            candidates: analysis.rankedMoves(info).map(move => ({ move: move.sq, visits: move.visits, label: analysis.candidateLabel(move) })),
          };
        }
        const worker = new Worker(base + `src/${game}/worker.ts`, { type: 'module' });
        if (game === 'gomoku') {
          const { parseRecord, position } = await import(base + 'src/gomoku/board.ts') as typeof import('../src/gomoku/board');
          const analysis = await import(base + 'src/gomoku/analysis.ts') as typeof import('../src/gomoku/analysis');
          const board = position(parseRecord(record));
          const { info, backend } = await cpu.search<typeof board.moves, import('../src/gomoku/search').SearchInfo, ReturnType<typeof analysis.analysisOptions>>(
            board.moves, analysis.analysisOptions(analysis.ANALYSIS_VISITS), worker,
          );
          return {
            toMove: board.turn === 1 ? 'black' : 'white', best: info.best, visits: info.visits, backend,
            candidates: analysis.analysisCandidates(board, info.moves).map(move => ({ move: move.square, visits: move.visits, label: analysis.candidateScore(move) })),
          };
        }
        if (game === 'xiangqi') {
          const analysis = await import(base + 'src/xiangqi/analysis.ts') as typeof import('../src/xiangqi/analysis');
          const board = analysis.importRecord(record).at(-1)!;
          const position = { fen: board.startFen, moves: board.moves };
          const { info, backend } = await cpu.search<typeof position, import('../src/xiangqi/search').SearchInfo, ReturnType<typeof analysis.analysisOptions>>(
            position, analysis.analysisOptions(analysis.ANALYSIS_VISITS), worker,
          );
          return {
            toMove: board.turn, best: info.best, visits: info.visits, backend,
            candidates: info.moves.filter(move => move.visits || move.exact)
              .map(move => ({ move: move.square, visits: move.visits, label: analysis.candidateScore(move) })),
          };
        }
        const analysis = await import(base + 'src/quoridor/analysis.ts') as typeof import('../src/quoridor/analysis');
        const board = analysis.importRecord(record).at(-1)!;
        const position = { moves: board.moves };
        const { info, backend } = await cpu.search<typeof position, import('../src/quoridor/search').SearchInfo, ReturnType<typeof analysis.analysisOptions>>(
          position, analysis.analysisOptions(analysis.ANALYSIS_VISITS), worker,
        );
        return {
          toMove: board.turn === 'north' ? 'black' : 'white', best: info.best, visits: info.visits, backend,
          candidates: info.moves.filter(move => move.visits || move.exact)
            .map(move => ({ move: move.action, visits: move.visits, label: analysis.candidateLabel(move.value) })),
        };
      }, { base, game, record, modelUrl });
      const { toMove, best, visits, backend, candidates } = result;
      const leader = candidates.find(candidate => candidate.move === best);
      if (!leader) throw new Error(`${game} search returned no leading candidate`);
      // Keep the engine recommendation first even when a solver or sequential halving promotes a move.
      const ranked = candidates.toSorted((a, b) => Number(b === leader) - Number(a === leader) || b.visits - a.visits);
      const marks = ranked.filter(candidate => candidate.visits >= leader.visits * 0.05).slice(0, model.marks)
        .map(({ move, label }, rank) => ({ move, label, rank }));
      Object.assign(data, { [game]: { record, toMove, best, marks } });
      console.log(`${game}: ${visits} visits via ${backend}, moves ${marks.map(mark => mark.move).join(', ')}`);
    }
    const dir = new URL('../src/generated/', import.meta.url);
    await mkdir(dir, { recursive: true });
    await writeFile(new URL('hub-marks.json', dir), JSON.stringify(data, null, 2) + '\n');
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
