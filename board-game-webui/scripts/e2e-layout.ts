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
    ['', 'Board Game Room'], ['reversi', 'Reversi'], ['reversi/ai', 'Play vs AI'], ['reversi/analysis', 'Analysis'],
    ['reversi/pvp', 'Two Players'], ['reversi/learn', 'Rules & About'],
    ['gomoku', 'Gomoku'], ['gomoku/ai', 'Play vs AI'], ['gomoku/analysis', 'Analysis'],
    ['gomoku/pvp', 'Two Players'], ['gomoku/learn', 'Rules & About'],
    ['xiangqi', 'Xiangqi'], ['xiangqi/ai', 'Play vs AI'], ['xiangqi/analysis', 'Analysis'],
    ['xiangqi/pvp', 'Two Players'], ['xiangqi/learn', 'Rules & About'],
    ['quoridor', 'Quoridor'], ['quoridor/ai', 'Play vs AI'], ['quoridor/analysis', 'Analysis'],
    ['quoridor/pvp', 'Two Players'], ['quoridor/learn', 'Rules & About'],
  ];
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    let sidebarX: number | undefined;
    for (const [route, name] of routes) {
      const xiangqi = route.startsWith('xiangqi');
      const quoridor = route.startsWith('quoridor');
      await page.goto(url + '#/' + route);
      await page.getByRole('heading', { name, exact: true, level: 1 }).waitFor();
      if (/\/(ai|analysis|pvp)$/.test(route)) {
        const gomoku = route.startsWith('gomoku/');
        const board = page.locator('.play-board ' + (quoridor ? '.quoridor-grid' : xiangqi ? '.xiangqi-grid' : gomoku ? '.gomoku-grid' : '.grid'));
        await board.waitFor();
        const sidebar = page.locator('.play > .side');
        await sidebar.waitFor();
        const sideBox = await sidebar.boundingBox();
        assert.ok(sideBox);
        sidebarX ??= sideBox.x;
        assert.ok(Math.abs(sideBox.x - sidebarX) <= 1, route + ' sidebar aligns at ' + width + '×' + height);
        const box = await board.boundingBox();
        assert.ok(box && (xiangqi ? Math.abs(box.width / box.height - .9) < .01 : Math.abs(box.width - box.height) < 1),
          route + ' board has the correct aspect ratio');
        const withCoordinates = quoridor ? await page.locator('.play-board .quoridor-board').boundingBox() :
          xiangqi ? await page.locator('.play-board .xiangqi-board').boundingBox() : box;
        assert.ok(withCoordinates && withCoordinates.y >= 0 && withCoordinates.y + withCoordinates.height <= height + 1,
          route + ' board fits vertically at ' + width + '×' + height);
        const cell = await board.locator('button').first().boundingBox();
        assert.ok(cell && cell.height >= (xiangqi || quoridor ? 30 : gomoku ? 24 : 40), 'Playable cells have sufficient space at ' + width + '×' + height);
      }
      if (route === 'reversi/analysis') await page.locator('.sq.best .mark').waitFor();
      if (route === 'quoridor/analysis') await page.locator('.quoridor-overlay [data-mark]').first().waitFor();
      if (route === 'quoridor/ai') {
        await page.locator('.quoridor-ai-page .loading').waitFor({ state: 'hidden' });
        assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1),
          'Quoridor AI fits in the fixed desktop frame at ' + width + '×' + height);
      }
      if (quoridor && !route.endsWith('/learn')) {
        const alignment = await page.locator('.quoridor-board').evaluate(board => {
          const cells = Array.from(board.querySelectorAll<HTMLButtonElement>('.quoridor-cell'));
          const ranks = Array.from(board.querySelectorAll('.quoridor-ranks > :nth-child(odd)'));
          const files = Array.from(board.querySelectorAll('.quoridor-files > :nth-child(odd)'));
          return cells.length === 81 && ranks.length === 9 && files.length === 9 && cells.every(cell => {
            const cellBox = cell.getBoundingClientRect();
            const rank = ranks[(Number(cell.style.gridRow) - 1) / 2].getBoundingClientRect();
            const file = files[(Number(cell.style.gridColumn) - 1) / 2].getBoundingClientRect();
            return Math.abs(cellBox.y + cellBox.height / 2 - rank.y - rank.height / 2) < 1 &&
              Math.abs(cellBox.x + cellBox.width / 2 - file.x - file.width / 2) < 1;
          });
        });
        assert.ok(alignment, route + ' coordinates align with every square at ' + width + '×' + height);
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' overflows at ' + width + '×' + height);
      if (!route) {
        const first = await page.locator('.game-entry .entry-board').first().boundingBox();
        assert.ok(first && first.y + first.height <= height + 1, 'The first board fits on the initial screen at ' + width + '×' + height);
        const heights = await page.locator('.entry-board > *').evaluateAll(thumbnails => thumbnails.map(board => board.getBoundingClientRect().height));
        assert.ok(Math.max(...heights) - Math.min(...heights) <= 4, 'The hub board previews have equal height');
      }
      await page.getByText('Copyright © 2026 narrastory').waitFor();
      const group = width === 1280 ? 'laptop' : width === 1440 ? 'desk' : null;
      const path = (!route || quoridor) && group
        ? 'shots/quoridor/' + group + '-' + (route ? route.split('/')[1] ?? 'home' : 'hub') + '.png'
        : 'shots/layout-' + (route.replace('/', '-') || 'home') + '-' + width + 'x' + height + '.png';
      await page.screenshot({ path, fullPage: true });
    }
  }
  const chinese = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  chinese.on('pageerror', error => failures.push(error.message));
  const recordExamples = { reversi: 'f5d6c3d3c4', gomoku: 'H8 I9 G7', xiangqi: 'h2e2 h9g7', quoridor: 'e8 e2 e6h d2' };
  for (const [game, example] of Object.entries(recordExamples)) {
    await chinese.goto(url + '#/' + game + '/analysis');
    const score = chinese.locator('.analysis-score');
    await score.getByRole('heading', { name: game === 'quoridor' ? '胜率' : '预期得分', exact: true }).waitFor();
    await chinese.locator('.ply').getByText('开局', { exact: true }).waitFor();
    await chinese.getByText('走两步之后显示走势', { exact: true }).waitFor();
    if (game === 'gomoku') {
      await score.getByText('开局阶段先参考下面的开局建议', { exact: true }).waitFor();
      assert.equal(await score.locator('.odds-bar').count(), 0);
    } else {
      await chinese.locator('.candidate-move').first().waitFor();
    }
    await chinese.screenshot({ path: 'shots/ui-polish/' + game + '-analysis.png', fullPage: true });
    await chinese.getByRole('button', { name: '导入棋谱', exact: true }).click();
    const dialog = chinese.getByRole('dialog');
    assert.equal(await dialog.getByLabel('粘贴棋谱').getAttribute('placeholder'), example);
    await dialog.getByRole('button', { name: '导入棋谱', exact: true }).waitFor();
    await chinese.screenshot({ path: 'shots/ui-polish/' + game + '-import.png' });
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await chinese.goto(url + '#/' + game + '/learn');
    await chinese.getByRole('tab', { name: '关于', exact: true }).click();
    await chinese.locator('.engine-about > .about-intro').waitFor();
    await chinese.screenshot({ path: 'shots/ui-polish/' + game + '-about.png' });
  }
  await chinese.close();
  const mobile = await browser.newPage({ locale: 'en-US', hasTouch: true, reducedMotion: 'reduce' });
  mobile.on('pageerror', error => failures.push(error.message));
  await mobile.goto(url);
  await mobile.waitForFunction(() => crossOriginIsolated);
  for (const [width, height] of [[360, 740], [390, 844], [768, 1024]]) {
    await mobile.setViewportSize({ width, height });
    for (const [route, name] of routes.filter(([route]) => /\/(ai|analysis|pvp)$/.test(route))) {
      await mobile.goto(url + '#/' + route);
      await mobile.getByRole('heading', { name, exact: true, level: 1 }).waitFor();
      const board = mobile.locator('.play-board');
      await board.waitFor();
      const box = await board.boundingBox();
      const gutter = await mobile.locator('.main').evaluate(main => Number.parseFloat(getComputedStyle(main).paddingLeft));
      assert.ok(box && Math.abs(box.width - (width - 2 * gutter)) <= 2, route + ' board fills the available width at ' + width + '×' + height);
      assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), route + ' overflows at ' + width + '×' + height);
    }
  }
  assert.deepEqual(failures, []);
  console.log('All four games fit the desktop and mobile sizes');
} finally {
  await browser.close();
}
