import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 720 } })
  await page.goto(process.argv[2] ?? 'http://localhost:4173/')
  await page.waitForFunction(() => crossOriginIsolated)
  await page.getByRole('heading', { name: 'Board Game Room', exact: true }).waitFor({ timeout: 5000 })
  await page.getByRole('link', { name: /^Reversi / }).click()
  await page.getByRole('heading', { name: 'Reversi Online', exact: true }).waitFor({ timeout: 5000 })
  for (const [label, path] of [
    ['Play vs AI', 'ai'], ['Analysis', 'analysis'], ['Two Players', 'pvp'], ['Rules & About', 'learn'],
  ]) {
    // Each mode is one of black's opening moves; the page changes after the move animation.
    await page.getByRole('button', { name: new RegExp('^' + label.replace('&', '\\&')) }).click()
    await page.waitForURL(url => new URL(url).hash === '#/reversi/' + path)
    await page.getByRole('heading', { name: label, exact: true, level: 1 }).waitFor()
    await page.getByText('Copyright © 2026 narrastory').waitFor()
    await page.getByRole('link', { name: 'Back', exact: true }).click()
  }
  await page.getByRole('button', { name: '中文', exact: true }).click()
  await page.getByRole('heading', { name: '黑白棋在线对弈平台' }).waitFor()
  await page.reload()
  await page.getByRole('heading', { name: 'Reversi Online', exact: true }).waitFor()
  for (const [width, height] of [[1280, 720], [1440, 900]]) {
    await page.setViewportSize({ width, height })
    await page.screenshot({ path: 'shots/home-' + width + '.png', fullPage: true })
  }
  console.log('Shell, routes and language passed')
} finally {
  await browser.close()
}
