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
    ['xiangqi', 'Chinese Chess'], ['xiangqi/ai', 'Play vs AI'], ['xiangqi/analysis', 'Analysis'],
    ['xiangqi/pvp', 'Two Players'], ['xiangqi/learn', 'Rules & About'],
  ];
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    for (const [route, name] of routes) {
      const xiangqi = route.startsWith('xiangqi');
      await page.goto(url + '#/' + route);
      await page.getByRole('heading', { name, exact: true, level: 1 }).waitFor();
      if (/\/(ai|analysis|pvp)$/.test(route)) {
        const gomoku = route.startsWith('gomoku/');
        const board = page.locator('.play-board ' + (xiangqi ? '.xiangqi-grid' : gomoku ? '.gomoku-grid' : '.grid'));
        await board.waitFor();
        const box = await board.boundingBox();
        assert.ok(box && (xiangqi ? Math.abs(box.width / box.height - .9) < .01 : Math.abs(box.width - box.height) < 1),
          route + ' board has the correct aspect ratio');
        const withCoordinates = xiangqi ? await page.locator('.play-board .xiangqi-board').boundingBox() : box;
        assert.ok(withCoordinates && withCoordinates.y >= 0 && withCoordinates.y + withCoordinates.height <= height + 1,
          route + ' board fits vertically at ' + width + '×' + height);
        const cell = await board.locator('button').first().boundingBox();
        assert.ok(cell && cell.height >= (xiangqi ? 30 : gomoku ? 24 : 40), 'Playable cells have sufficient space at ' + width + '×' + height);
      }
      if (route === 'reversi/analysis') await page.locator('.sq.best .mark').waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' overflows at ' + width + '×' + height);
      if (!route) {
        assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1), 'The hub fits vertically');
        const heights = await page.locator('.entry-board > *').evaluateAll(thumbnails => thumbnails.map(board => board.getBoundingClientRect().height));
        assert.ok(Math.max(...heights) - Math.min(...heights) <= 4, 'The hub board previews have equal height');
      }
      await page.getByText('Copyright © 2026 narrastory').waitFor();
      await page.screenshot({ path: 'shots/layout-' + (route.replace('/', '-') || 'home') + '-' + width + 'x' + height + '.png', fullPage: true });
    }
  }
  const mobile = await browser.newPage({ locale: 'en-US', hasTouch: true, reducedMotion: 'reduce' });
  mobile.on('pageerror', error => failures.push(error.message));
  for (const [width, height] of [[360, 740], [390, 844], [768, 1024]]) {
    await mobile.setViewportSize({ width, height });
    for (const [route, name] of routes.filter(([route]) => route.startsWith('xiangqi') && !route.endsWith('/learn'))) {
      await mobile.goto(url + '#/' + route);
      await mobile.getByRole('heading', { name, exact: true, level: 1 }).waitFor();
      const board = mobile.locator('.xiangqi-board');
      await board.waitFor();
      const box = await board.boundingBox();
      const gutter = await mobile.locator('.main').evaluate(main => Number.parseFloat(getComputedStyle(main).paddingLeft));
      assert.ok(box && Math.abs(box.width - (width - 2 * gutter)) <= 2, route + ' board fills the available width at ' + width + '×' + height);
      assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), route + ' overflows at ' + width + '×' + height);
    }
  }
  assert.deepEqual(failures, []);
  console.log('All three games fit the desktop sizes and Xiangqi fits the mobile sizes');
} finally {
  await browser.close();
}
