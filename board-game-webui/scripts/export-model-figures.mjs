import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

// Run from board-game-webui after npm run build. An optional argument selects a single game.
const destinations = {
  reversi: 'Ming-Reversi', gomoku: 'Ming-Gomoku',
  quoridor: 'Ming-Quoridor', xiangqi: 'Ming-Xiangqi',
};
const requestedGame = process.argv[2];
const games = Object.entries(destinations).filter(([game]) => !requestedGame || game === requestedGame);
if (games.length === 0) throw new Error(`Unknown game: ${requestedGame}`);
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
const { port } = server.httpServer.address();
let browser;

try {
  browser = await chromium.launch({ channel: 'chrome' });
  for (const [locale, tabLabel, suffix] of [['en-US', 'About', 'en'], ['zh-CN', '关于', 'zh-CN']]) {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2, locale, serviceWorkers: 'block',
    });
    for (const [game, directory] of games) {
      await page.goto(`http://127.0.0.1:${port}/#/${game}/learn`);
      await page.getByRole('tab', { name: tabLabel, exact: true }).click();
      const figure = page.locator('.paper-figure');
      await figure.waitFor({ state: 'visible' });
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const path = new URL(`../../${directory}/docs/model-architecture.${suffix}.png`, import.meta.url);
      await mkdir(new URL('.', path), { recursive: true });
      await figure.screenshot({ path: fileURLToPath(path), animations: 'disabled' });
      console.log(fileURLToPath(path));
    }
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
