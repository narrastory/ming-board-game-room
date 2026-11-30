import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 720 } })
  const base = process.argv[2] ?? 'http://localhost:4173/'
  const hubModels: string[] = []
  page.on('request', request => { if (new URL(request.url()).pathname.endsWith('.onnx')) hubModels.push(request.url()) })
  await page.goto(base)
  await page.waitForFunction(() => crossOriginIsolated)
  await page.getByRole('heading', { name: 'Board Game Room', exact: true }).waitFor({ timeout: 5000 })
  assert.equal(await page.getByRole('link', { name: 'GitHub', exact: true }).getAttribute('href'),
    'https://github.com/narrastory/ming-board-game-room')
  const mute = page.getByRole('button', { name: 'Mute sounds', exact: true })
  const unmute = page.getByRole('button', { name: 'Turn sounds on', exact: true })
  assert.equal(await mute.getAttribute('aria-pressed'), 'true')
  await mute.click()
  await page.reload()
  assert.equal(await unmute.getAttribute('aria-pressed'), 'false')
  await unmute.click()
  assert.equal(await page.evaluate(() => localStorage.getItem('sound')), 'on')
  const games = [
    ['reversi', 'Reversi', '黑白棋'], ['gomoku', 'Gomoku', '五子棋'],
    ['xiangqi', 'Xiangqi', '中国象棋'], ['quoridor', 'Quoridor', '步步为营'],
  ]
  const engines: Record<string, [string, string]> = {
    reversi: ['Ming-Reversi h1', '838,998'], gomoku: ['Ming-Gomoku', '1,490,700'],
    xiangqi: ['Ming-Xiangqi', '2,937,527'], quoridor: ['Ming-Quoridor', '631,010'],
  }
  const modes = [
    ['ai', 'Play vs AI', '对战 AI'], ['analysis', 'Analysis', '棋局分析'],
    ['pvp', 'Two Players', '双人对战'], ['learn', 'Rules & About', '规则与关于'],
  ]
  async function checkLobby(language: 'en' | 'zh') {
    const chinese = language === 'zh'
    const position = chinese ? 2 : 1
    await page.getByRole('heading', { name: chinese ? '棋室' : 'Board Game Room', exact: true, level: 1 }).waitFor()
    assert.equal(await page.locator('.hub-thesis').innerText({ timeout: 3000 }), chinese
      ? '四个小模型，在你的浏览器里下棋。' : 'Four small models playing board games in your browser.')
    assert.deepEqual(await page.locator('.hub-amount').allTextContents(), ['4', chinese ? '590万' : '5.9M', '24MB', '0'])
    assert.match(await page.locator('.hub-scale').innerText(), /1,200/)
    assert.match(await page.getByRole('contentinfo').innerText(), chinese ? /模型、训练代码和网页全部开源/ : /Models, training code and this site are open source/)
    for (const game of games) {
      const entry = page.getByRole('link', { name: game[position], exact: true })
      assert.ok(await entry.getAttribute('aria-describedby'))
      assert.match(await entry.locator('.entry-model-id').innerText(), new RegExp(engines[game[0]][0]))
      assert.match(await entry.locator('.entry-ai-pick').innerText(), chinese ? /AI 推荐/ : /AI suggests/)
    }
  }
  await checkLobby('en')
  await page.setViewportSize({ width: 1440, height: 900 })
  const firstEntry = page.locator('.game-entry').first()
  const marks = firstEntry.locator('[data-hub-rank]')
  const opacities = () => marks.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).opacity))
  assert.ok(await marks.count() > 0, 'the sample has real candidate labels')
  await page.mouse.move(0, 0)
  assert.ok((await opacities()).every(value => value === '0'))
  await firstEntry.hover()
  await page.waitForFunction(() => [...document.querySelectorAll('.game-entry:first-child [data-hub-rank]')].every(node => getComputedStyle(node).opacity === '1'))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.mouse.move(0, 0)
  assert.ok((await opacities()).every(value => value === '0'))
  await firstEntry.hover()
  assert.ok((await opacities()).every(value => value === '1'))
  await page.mouse.move(0, 0)
  await page.keyboard.press('Tab')
  await firstEntry.focus()
  assert.ok((await opacities()).every(value => value === '1'))
  await page.getByRole('button', { name: '中文', exact: true }).click()
  await checkLobby('zh')
  assert.deepEqual(hubModels, [], 'the lobby serves precomputed labels without downloading any model')
  await page.getByRole('button', { name: 'English', exact: true }).click()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.setViewportSize({ width: 1280, height: 720 })
  async function checkBackLinks(language: 'en' | 'zh') {
    const localized = language === 'zh' ? 1 : 0
    const hub = language === 'zh' ? '全部棋类' : 'All games'
    const allGames = page.getByRole('banner').getByRole('link', { name: hub, exact: true })
    for (const [game, ...names] of games) {
      const name = names[localized]
      await page.goto(base + '#/' + game)
      const heading = page.getByRole('heading', { name, exact: true, level: 1 })
      await heading.waitFor()
      const [engine, parameters] = engines[game]
      const footer = page.getByRole('contentinfo')
      assert.equal(await footer.getByText(language === 'zh' ? '引擎 ' + engine : 'Engine: ' + engine, { exact: true }).count(), 1,
        game + ' shows its engine in the footer')
      assert.equal(await footer.getByText(language === 'zh' ? '模型 ' + parameters + ' 参数' : 'Model: ' + parameters + ' parameters',
        { exact: true }).count(), 1)
      assert.equal(await footer.getByRole('link', { name: 'github.com/narrastory/ming-board-game-room', exact: true }).getAttribute('href'),
        'https://github.com/narrastory/ming-board-game-room')
      assert.equal(await allGames.count(), 1, game + ' shows the localized link to all games in the top bar')
      assert.equal(await page.getByRole('main').getByRole('link', { name: hub, exact: true }).count(), 0)
      await allGames.click()
      await page.waitForURL(url => new URL(url).hash === '#/' || !new URL(url).hash)
      await allGames.waitFor({ state: 'hidden' })
      for (const [mode, ...titles] of modes) {
        await page.goto(base + '#/' + game + '/' + mode)
        await page.getByRole('heading', { name: titles[localized], exact: true, level: 1 }).waitFor()
        assert.equal(await allGames.count(), 1, game + '/' + mode + ' can reach all games from the top bar')
        await page.getByRole('link', { name, exact: true }).click()
        await page.waitForURL(url => new URL(url).hash === '#/' + game)
      }
    }
  }
  for (const [game, heading] of games) {
    await page.goto(base + '#/' + game)
    await page.getByRole('heading', { name: heading, exact: true, level: 1 }).waitFor()
    const labels = page.locator('.modes .mode-name')
    await labels.first().waitFor()
    assert.deepEqual(await labels.allTextContents(), modes.map(([, title]) => title))
  }
  await checkBackLinks('en')
  await page.goto(base + '#/')
  await page.getByRole('link', { name: 'Reversi', exact: true }).click()
  await page.getByRole('heading', { name: 'Reversi', exact: true }).waitFor({ timeout: 5000 })
  for (const [path, label] of modes) {
    // Each mode is one of black's opening moves; the page changes after the move animation.
    await page.getByRole('button', { name: new RegExp('^' + label.replace('&', '\\&')) }).click()
    await page.waitForURL(url => new URL(url).hash === '#/reversi/' + path)
    await page.getByRole('heading', { name: label, exact: true, level: 1 }).waitFor()
    await page.getByText('Copyright © 2026 narrastory').waitFor()
    await page.getByRole('link', { name: 'Reversi', exact: true }).click()
  }
  await page.getByRole('button', { name: '中文', exact: true }).click()
  await page.getByRole('heading', { name: '黑白棋', exact: true }).waitFor()
  await checkBackLinks('zh')
  await page.goto(base + '#/reversi')
  await page.reload()
  await page.getByRole('heading', { name: 'Reversi', exact: true }).waitFor()
  for (const [width, height] of [[1280, 720], [1440, 900]]) {
    await page.setViewportSize({ width, height })
    await page.screenshot({ path: 'shots/home-' + width + '.png', fullPage: true })
  }
  console.log('Shell, routes and language passed')
} finally {
  await browser.close()
}
