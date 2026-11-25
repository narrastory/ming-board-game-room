import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ locale: 'en-US', reducedMotion: 'reduce' });
  const failures: string[] = [];
  page.on('pageerror', error => failures.push(error.message));
  const url = process.argv[2] ?? 'http://localhost:4173/';
  await page.goto(url);
  await page.getByText('Engine ready').waitFor({ timeout: 60000 });

  const sizes = [[360, 740], [390, 844], [768, 1024], [1280, 720], [1440, 900], [1920, 1080]];
  const routes = [
    ['', 'Reversi Online'], ['ai', 'Play vs AI'], ['analysis', 'Analysis'],
    ['pvp', 'Two Players'], ['learn', 'Rules & About'],
  ];
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    for (const [route, name] of routes) {
      await page.goto(url + '#/' + route);
      await page.getByRole('heading', { name, exact: true, level: 1 }).waitFor();
      if (['ai', 'analysis', 'pvp'].includes(route)) {
        const board = page.locator('.play-board .grid');
        await board.waitFor();
        const box = await board.boundingBox();
        assert.ok(box && Math.abs(box.width - box.height) < 1, route + ' board is square');
        assert.ok(box.y >= 0 && box.y + box.height <= height + 1, route + ' board fits vertically at ' + width + '×' + height);
        // The whole board (coordinates, rim and grid) spans the screen width minus the 16px gutters.
        if (width < 900) assert.equal(Math.round((await page.locator('.play-board .board').boundingBox())!.width), width - 32);
        const cell = await board.locator('button').first().boundingBox();
        assert.ok(cell && cell.height >= 40, 'Playable cells are at least 40px at ' + width + '×' + height);
      }
      if (route === 'analysis') await page.locator('.sq.best .mark').waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' overflows at ' + width + '×' + height);
      await page.getByText('Copyright © 2026 narrastory').waitFor();
      await page.screenshot({ path: 'shots/layout-' + (route || 'home') + '-' + width + 'x' + height + '.png', fullPage: true });
    }
  }
  assert.deepEqual(failures, []);
  console.log('Five pages fit all six specified screen sizes');
} finally {
  await browser.close();
}
