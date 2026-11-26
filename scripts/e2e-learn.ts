import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 720 } });
  const failures: string[] = [];
  page.on('pageerror', error => failures.push(error.message));
  await page.route('**/{models,ort}/**', route => route.abort());
  await page.goto((process.argv[2] ?? 'http://localhost:4173/') + '#/learn');
  await page.waitForFunction(() => crossOriginIsolated);
  await page.getByRole('heading', { name: '黑白棋是什么？' }).waitFor();
  assert.equal(await page.getByRole('group', { name: '黑白棋棋盘' }).count(), 2);
  await page.screenshot({ path: 'shots/rules-1280.png', fullPage: true });
  await page.getByRole('tab', { name: '关于', exact: true }).click();
  await page.getByRole('heading', { name: '模型结构' }).waitFor();
  assert.equal(await page.locator('.formula svg').count(), 4);
  assert.equal(await page.locator('[data-mjx-error]').count(), 0);
  assert.deepEqual(await page.locator('.bench tbody tr').allTextContents(), ['517342387.5%±4.6%+338', '10861310146.3%±6.9%−26', '12711311638.8%±6.8%−80', '15521413429.5%±6.3%−151']);
  await page.screenshot({ path: 'shots/about-1280.png', fullPage: true });
  await page.getByRole('button', { name: 'English' }).click();
  await page.getByRole('heading', { name: 'Model architecture' }).waitFor();
  assert.equal(await page.locator('.formula svg').count(), 4);
  assert.equal(await page.getByRole('link', { name: 'Edax', exact: true }).getAttribute('href'), 'https://github.com/abulmo/edax-reversi');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'shots/about-390.png', fullPage: true });
  await page.getByRole('tab', { name: 'Rules', exact: true }).click();
  await page.getByRole('heading', { name: 'What is Reversi?' }).waitFor();
  await page.screenshot({ path: 'shots/rules-390.png', fullPage: true });
  assert.equal(await page.getByRole('link', { name: 'Play a game against the AI' }).getAttribute('href'), '#/ai');
  assert.deepEqual(failures, []);
  console.log('Bilingual rules, demonstration boards, model data, architecture and equations passed');
} finally {
  await browser.close();
}
