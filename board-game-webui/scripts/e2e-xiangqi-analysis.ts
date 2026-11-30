import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { parseIccs } from '../src/xiangqi/actions';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const context = await browser.newContext({ locale: 'zh-CN', permissions: ['clipboard-read', 'clipboard-write'], viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const base = process.argv[2] ?? 'http://localhost:4173/';
  await page.goto(base + '#/xiangqi');
  await page.waitForFunction(() => crossOriginIsolated);
  await page.locator('button[data-square="c2"]').click();
  await page.getByText('第 1 / 1 手', { exact: true }).waitFor();
  const board = page.locator('.xiangqi-grid');
  const point = (square: string) => board.locator('[data-square="' + square + '"]');
  const assertLastMoveGeometry = async (from: string, to: string, reference: string) => {
    const [source, destination, peer, movedPiece, peerPiece] = await Promise.all([
      point(from).boundingBox(), point(to).boundingBox(), point(reference).boundingBox(),
      point(to).locator('.xiangqi-piece:not(.ghost)').boundingBox(),
      point(reference).locator('.xiangqi-piece:not(.ghost)').boundingBox(),
    ]);
    assert.ok(source && destination && peer && movedPiece && peerPiece);
    for (const axis of ['width', 'height'] as const) {
      assert.ok(Math.abs(source[axis] - peer[axis]) < 1, 'Last-move origin must occupy a full intersection');
      assert.ok(Math.abs(destination[axis] - peer[axis]) < 1, 'Last-move destination must occupy a full intersection');
      assert.ok(Math.abs(movedPiece[axis] - peerPiece[axis]) < 1, 'A moved piece must retain its size');
    }
    assert.ok(Math.abs(movedPiece.x + movedPiece.width / 2 - destination.x - destination.width / 2) < 1);
    assert.ok(Math.abs(movedPiece.y + movedPiece.height / 2 - destination.y - destination.height / 2) < 1);
  };
  await assertLastMoveGeometry('b0', 'c2', 'h2');
  await page.getByRole('button', { name: 'English' }).click();
  await page.getByRole('button', { name: 'H8+7', exact: true }).waitFor();

  const importMoves = async (text: string) => {
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const textbox = dialog.getByRole('textbox', { name: 'Paste a game record' });
    assert.equal(await textbox.getAttribute('placeholder'), 'h2e2 h9g7');
    assert.equal(await dialog.getByRole('button', { name: 'Cancel' }).isVisible(), true);
    await textbox.fill(text);
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  };
  await importMoves('h2e2 h9g7 h0g2');
  await page.getByText('256 / 256 visits', { exact: true }).waitFor({ timeout: 120000 });
  await page.getByRole('heading', { name: 'Expected score', exact: true }).waitFor();
  await page.getByText('A win scores 1, a draw 0.5.', { exact: true }).waitFor();
  const percentages = (await page.locator('.xiangqi-odds strong').allTextContents()).map(text => Number.parseInt(text));
  assert.equal(percentages.length, 3);
  assert.equal(percentages.reduce((sum, value) => sum + value, 0), 100);
  const top = page.locator('.xiangqi-candidates li.top');
  assert.equal(await top.locator('.cand-value > span').innerText(), Math.round(percentages[2] + percentages[1] / 2) + '%');
  const rows = page.locator('.xiangqi-candidates li');
  await page.getByText('Sorted by search count', { exact: true }).waitFor();
  await page.getByRole('button', { name: /^Show all \d+ moves$/ }).click();
  const searches = (await rows.locator('.cand-visits').allTextContents()).map(label => Number.parseInt(label));
  assert.ok(searches.length > 4 && searches.every((count, index) => index === 0 || count <= searches[index - 1]));
  const pv = await top.locator('.cand-line').getAttribute('title');
  assert.ok(pv && pv.split(' ').length <= 12);
  await page.getByRole('button', { name: 'Show top moves only' }).click();
  const second = rows.nth(1);
  const third = rows.nth(2);
  const arrow = board.locator('.xiangqi-arrow');
  const assertArrowFor = async (row: typeof top) => {
    assert.equal(await arrow.count(), 1);
    const move = await row.getAttribute('data-move');
    assert.ok(move);
    assert.equal(await arrow.getAttribute('data-move'), move);
    assert.equal(await board.locator('.xiangqi-arrows text').count(), 0);
    assert.equal(await arrow.evaluate(element => {
      const polygon = element as SVGPolygonElement;
      const square = Number(polygon.dataset.move) % 90;
      const tip = polygon.points.getItem(3);
      const x = square % 9 + .5;
      const y = 9.5 - Math.floor(square / 9);
      const hasPiece = !!polygon.closest('.xiangqi-grid')?.querySelector('[data-point="' + square + '"] .xiangqi-piece');
      const clearance = Math.hypot(tip.x - x, tip.y - y);
      return hasPiece ? clearance > .44 && clearance < .5 : clearance > 0 && clearance < .3;
    }), true, 'Arrow tip stays clear of pieces at the destination');
  };
  await assertArrowFor(top);
  await second.hover();
  await assertArrowFor(second);
  assert.equal(await second.evaluate(row => row.classList.contains('previewing')), true);
  await second.getByRole('button').focus();
  await page.keyboard.press('Tab');
  await assertArrowFor(third);
  assert.equal(await third.evaluate(row => row.classList.contains('previewing')), true);
  assert.equal(await rows.and(page.locator('.previewing')).count(), 1);
  await third.getByRole('button').evaluate(button => button.blur());
  await assertArrowFor(second);
  await page.getByRole('heading', { name: 'Analysis', exact: true }).hover();
  await assertArrowFor(top);
  assert.equal(await rows.and(page.locator('.previewing')).count(), 0);

  // Scores are written on destinations, one per point, and never collide.
  const marks = board.locator('.xiangqi-mark');
  const markBoxes = await marks.evaluateAll(elements => elements.map(element => {
    const box = element.getBoundingClientRect();
    return [box.left, box.top, box.right, box.bottom];
  }));
  assert.ok(markBoxes.length >= 1 && markBoxes.length <= 8, 'Board shows a handful of candidate scores');
  assert.ok(markBoxes.every((a, i) => markBoxes.every((b, j) => i >= j ||
    a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1])), 'Candidate scores do not overlap');
  assert.equal(await board.locator('.xiangqi-mark.best').count(), 1);
  assert.equal(await board.locator('.xiangqi-mark.best').getAttribute('data-move'), await top.getAttribute('data-move'));
  // Hovering a piece isolates its moves: no arrows, and only that piece's scores stay at full strength.
  const origin = Math.floor(Number(await top.getAttribute('data-move')) / 90);
  await board.locator('[data-point="' + origin + '"]').hover();
  assert.equal(await arrow.count(), 0);
  const bright = await board.locator('.xiangqi-mark:not(.dim)').evaluateAll(elements =>
    elements.map(element => Math.floor(Number((element as HTMLElement).dataset.move) / 90)));
  assert.ok(bright.length > 0 && bright.every(from => from === origin), 'Only the hovered piece keeps bright scores');
  // Hovering a score previews that move with a single arrow.
  const otherMark = board.locator('.xiangqi-mark:not(.best)').first();
  if (await otherMark.count()) {
    const move = await otherMark.getAttribute('data-move');
    await board.locator('[data-point="' + Number(move) % 90 + '"]').hover();
    assert.equal(await arrow.count(), 1);
    assert.equal(await arrow.getAttribute('data-move'), move);
  }
  await page.getByRole('heading', { name: 'Analysis', exact: true }).hover();
  await assertArrowFor(top);
  await top.getByRole('button').click();
  await page.getByText('Move 4 / 4', { exact: true }).waitFor();
  await page.keyboard.press('ArrowLeft');
  await page.getByText('Move 3 / 4', { exact: true }).waitFor();
  await assertLastMoveGeometry('h0', 'g2', 'b2');
  await page.keyboard.press('ArrowRight');
  await page.getByText('Move 4 / 4', { exact: true }).waitFor();
  assert.equal(await page.locator('.navigator .btn').last().getAttribute('title'), 'Flip board');
  await page.keyboard.press('Home');
  await page.getByText('Start · 4 moves', { exact: true }).waitFor();
  await page.keyboard.press('End');
  await page.getByText('Move 4 / 4', { exact: true }).waitFor();

  await importMoves('b0c2 c6c5 g3g4 b9c7 h0g2 a9a8 a0a1 a8g8 b2b6 g6g5');
  await page.locator('.xiangqi-record .move-link').nth(4).click();
  await page.getByText('Move 5 / 10', { exact: true }).waitFor();
  const [recorded] = parseIccs('a9a8');
  const alternative = page.locator(`.analysis-candidates:not([data-previous-ply]) li:not([data-move="${recorded}"]) button`).first();
  await alternative.waitFor({ timeout: 120000 });
  await alternative.press('Enter');
  await page.getByText('Move 6 / 6', { exact: true }).waitFor();
  const toast = page.locator('.branch-toast');
  await toast.getByText('New line from move 5; the 5 later moves were removed.', { exact: true }).waitFor();
  await toast.getByRole('button', { name: 'Undo' }).click();
  await page.getByText('Move 5 / 10', { exact: true }).waitFor();
  await toast.waitFor({ state: 'hidden' });
  await point('a9').click();
  await point('a8').click();
  await page.getByText('Move 6 / 10', { exact: true }).waitFor();
  assert.equal(await toast.count(), 0);

  await importMoves('4k3r/4a3R/9/9/9/9/9/9/4K4/9 w - - 0 1');
  const adjacentCapture = rows.filter({ hasText: 'R1+1' });
  await adjacentCapture.waitFor();
  await assertArrowFor(adjacentCapture);
  // A score on a captured piece is a corner tag that leaves the character readable.
  const tag = board.locator('.xiangqi-mark.on-piece').first();
  await tag.waitFor();
  const [tagBox, capturedBox] = await Promise.all([
    tag.boundingBox(), tag.locator('xpath=..').locator('.xiangqi-piece').first().boundingBox(),
  ]);
  assert.ok(tagBox && capturedBox);
  const inner = { left: capturedBox.x + capturedBox.width * .3, top: capturedBox.y + capturedBox.height * .3,
    right: capturedBox.x + capturedBox.width * .7, bottom: capturedBox.y + capturedBox.height * .7 };
  assert.ok(tagBox.x >= inner.right || tagBox.y + tagBox.height <= inner.top ||
    tagBox.x + tagBox.width <= inner.left || tagBox.y >= inner.bottom, 'Capture score stays off the piece character');

  const fen = '4k4/9/9/9/9/P8/9/9/9/3K5 b - - 3 15';
  await importMoves(fen);
  await page.locator('.navigator .ply').getByText('Start', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Copy FEN', exact: true }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), fen);
  await importMoves(fen + ' moves e9e8');
  await page.getByText('Move 1 / 1', { exact: true }).waitFor();
  const firstRound = page.locator('.xiangqi-record tbody tr').first();
  assert.equal(await firstRound.locator('td').nth(0).innerText(), '15');
  assert.equal(await firstRound.locator('td').nth(1).innerText(), '');
  assert.equal(await firstRound.locator('td').nth(2).innerText(), 'K5+1');
  await page.getByRole('button', { name: 'Copy moves', exact: true }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), fen + ' moves e9e8');
  await importMoves('4k4/9 w - - 0 1');
  await page.getByRole('alert').getByText('The FEN is not valid').waitFor();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').fill('h2e2 h9h8');
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await dialog.getByText('Move 2 is illegal').waitFor();
  assert.deepEqual(errors, []);
  console.log('Xiangqi analysis, W/D/L, candidate moves, navigation, notation and FEN/ICCS import and copy passed');
} finally {
  await browser.close();
}
