import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 720 } });
  const base = process.argv[2] ?? 'http://localhost:4173/';
  const failures: string[] = [];
  page.on('pageerror', error => failures.push(error.message));
  await page.route('**/{models,ort}/**', route => route.abort());
  await page.goto(base + '#/learn');
  await page.waitForFunction(() => crossOriginIsolated);
  await page.getByRole('heading', { name: '黑白棋是什么？' }).waitFor();
  assert.equal(await page.getByRole('group', { name: '黑白棋棋盘' }).count(), 2);
  await page.screenshot({ path: 'shots/rules-1280.png', fullPage: true });
  await page.getByRole('tab', { name: '关于', exact: true }).click();
  await page.getByRole('heading', { name: '模型结构' }).waitFor();
  assert.equal(await page.locator('.formula-math > svg').count(), 4);
  assert.equal(await page.locator('[data-mjx-error]').count(), 0);
  const results = await page.locator('.bench tbody tr').evaluateAll(rows =>
    rows.map(row => Array.from(row.children, cell => cell.textContent)));
  assert.deepEqual(results, [
    ['5', '175', '2', '23', '88.00%', '83.75–92.00%', '+346'],
    ['9', '110', '9', '81', '57.25%', '51.25–63.25%', '+51'],
    ['10', '89', '16', '95', '48.50%', '43.50–53.50%', '−10'],
    ['12', '69', '9', '122', '36.75%', '32.00–41.50%', '−94'],
    ['15', '54', '12', '134', '30.00%', '25.25–34.75%', '−147'],
  ]);
  await page.screenshot({ path: 'shots/about-1280.png', fullPage: true });
  await page.getByRole('button', { name: 'English' }).click();
  await page.getByRole('heading', { name: 'Model architecture' }).waitFor();
  assert.equal(await page.locator('.formula-math > svg').count(), 4);
  assert.equal(await page.getByRole('link', { name: 'Edax', exact: true }).getAttribute('href'), 'https://github.com/abulmo/edax-reversi');
  await page.getByRole('tab', { name: 'Rules', exact: true }).click();
  await page.getByRole('heading', { name: 'What is Reversi?' }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Play a game against the AI' }).getAttribute('href'), '#/reversi/ai');
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const tab of ['About', '关于']) {
    if (tab === '关于') await page.getByRole('button', { name: '中文', exact: true }).click();
    const widths: number[] = [];
    for (const game of ['reversi', 'gomoku', 'xiangqi', 'quoridor']) {
      await page.goto(base + '#/' + game + '/learn');
      await page.getByRole('tab', { name: tab, exact: true }).click();
      const article = page.locator('.engine-about');
      await article.waitFor();
      const layout = await article.evaluate(node => {
        const column = node.getBoundingClientRect();
        const blocks = Array.from(node.querySelectorAll(':scope > p, :scope > .paper-figure, :scope > .table-wrap, .table-wrap > table'));
        return {
          width: column.width,
          misaligned: blocks.filter(block => {
            const rect = block.getBoundingClientRect();
            return Math.abs(rect.left - column.left) > 1 || Math.abs(rect.right - column.right) > 1;
          }).map(block => block.className || block.tagName),
          pageOverflows: document.documentElement.scrollWidth > innerWidth,
        };
      });
      assert.deepEqual(layout.misaligned, [], game + ' About text, figures and tables share the same column');
      assert.equal(layout.pageOverflows, false);
      widths.push(layout.width);
      if (tab === '关于') await page.screenshot({ path: 'shots/learn-alignment/' + game + '.png', fullPage: true });
    }
    assert.ok(Math.max(...widths) - Math.min(...widths) <= 1, 'The four games use the same article width');
  }
  assert.deepEqual(failures, []);
  console.log('Bilingual rules, demonstration boards, model data, architecture and equations passed');
} finally {
  await browser.close();
}
