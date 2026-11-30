import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { preview } from 'vite';

const mount = '/reversi-review/';
const server = await preview({ base: mount, preview: { host: '127.0.0.1', port: 0, strictPort: true } });
const { port } = server.httpServer.address() as AddressInfo;
const url = 'http://127.0.0.1:' + port + mount;
const suites = ['shell', 'gomoku', 'gomoku-history', 'gomoku-review', 'xiangqi', 'xiangqi-ai', 'xiangqi-analysis',
  'quoridor', 'quoridor-ai', 'quoridor-analysis', 'loader', 'pvp', 'ai', 'analysis', 'analysis-layout', 'learn', 'layout', 'version', 'startup', 'fallback'];

try {
  for (const suite of suites) {
    console.log('\n' + suite);
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/e2e-' + suite + '.ts', url], { stdio: 'inherit' });
      child.on('error', reject);
      child.on('exit', code => code === 0 ? resolve() : reject(new Error(suite + ' exited with ' + code)));
    });
  }
} finally {
  await server.close();
}
