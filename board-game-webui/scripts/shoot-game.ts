import { chromium } from "playwright-core";
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
await page.goto("http://localhost:4173/#/pvp");
const board = page.getByRole("group", { name: "黑白棋棋盘" });
for (let i = 0; i < 16; i++) { await board.locator("[data-legal]").first().click(); await page.waitForTimeout(120); }
await page.waitForTimeout(500);
await page.screenshot({ path: "shots/v2/desk-pvp-game.png" });
await page.goto("http://localhost:4173/#/analysis");
await page.getByText("引擎已就绪").waitFor({ timeout: 60000 }).catch(() => {});
const grid = page.getByRole("group", { name: "黑白棋棋盘" });
for (const sq of ["f5", "d6", "c3", "d3", "c4", "f4"]) { await grid.getByRole("button", { name: sq, exact: true }).click(); await page.waitForTimeout(1200); }
await page.waitForTimeout(4000);
await page.screenshot({ path: "shots/v2/desk-analysis-game.png", fullPage: true });
await browser.close();
