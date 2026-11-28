import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ locale: 'en-US', reducedMotion: 'reduce' });
  const failures: string[] = [];
  page.on('pageerror', error => failures.push(error.message));
  const url = process.argv[2] ?? 'http://localhost:4173/';
  await page.goto(url);
  await page.waitForFunction(() => crossOriginIsolated);
  const sizes = [[1280, 720], [1440, 900], [1920, 1080]];
  const routes = [
    ['', 'Board Game Room'], ['reversi', 'Reversi Online'], ['reversi/ai', 'Play vs AI'], ['reversi/analysis', 'Analysis'],
    ['reversi/pvp', 'Two Players'], ['reversi/learn', 'Rules & About'],
    ['gomoku', 'Gomoku'], ['gomoku/ai', 'Play vs AI'], ['gomoku/analysis', 'Analysis'],
    ['gomoku/pvp', 'Two Players'], ['gomoku/learn', 'Rules & About'],
  ];
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    for (const [route, name] of routes) {
      await page.goto(url + '#/' + route);
      await page.getByRole('heading', { name, exact: true, level: 1 }).waitFor();
      if (/\/(ai|analysis|pvp)$/.test(route)) {
        const gomoku = route.startsWith('gomoku/');
        const board = page.locator('.play-board ' + (gomoku ? '.gomoku-grid' : '.grid'));
        await board.waitFor();
        const box = await board.boundingBox();
        assert.ok(box && Math.abs(box.width - box.height) < 1, route + ' board is square');
        assert.ok(box.y >= 0 && box.y + box.height <= height + 1, route + ' board fits vertically at ' + width + '×' + height);
        const cell = await board.locator('button').first().boundingBox();
        assert.ok(cell && cell.height >= (gomoku ? 24 : 40), 'Playable cells have sufficient space at ' + width + '×' + height);
      }
      if (route === 'reversi/analysis') await page.locator('.sq.best .mark').waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' overflows at ' + width + '×' + height);
      await page.getByText('Copyright © 2026 narrastory').waitFor();
      await page.screenshot({ path: 'shots/layout-' + (route.replace('/', '-') || 'home') + '-' + width + 'x' + height + '.png', fullPage: true });
    }
  }
  assert.deepEqual(failures, []);
  console.log('Both games fit all three desktop sizes');
} finally {
  await browser.close();
}
