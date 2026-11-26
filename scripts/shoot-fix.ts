import { chromium } from "playwright-core";
const browser = await chromium.launch({ channel: "chrome" });
for (const [lang, w, h] of [["zh-CN", 1440, 900], ["en-US", 1440, 900], ["zh-CN", 390, 844]] as const) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, locale: lang });
  await page.goto("http://localhost:4173/#/learn");
  await page.getByRole("tab").nth(1).click();
  await page.locator(".paper-figure").screenshot({ path: `shots/v2/fig-${lang}-${w}.png` });
  await page.close();
}
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
await page.goto("http://localhost:4173/#/pvp");
const board = page.getByRole("group", { name: "黑白棋棋盘" });
for (let i = 0; i < 22; i++) { await board.locator("[data-legal]").first().click(); await page.waitForTimeout(80); }
await page.waitForTimeout(400);
await page.screenshot({ path: "shots/v2/pvp-table.png" });
await page.goto("http://localhost:4173/#/analysis");
await page.getByText("引擎已就绪").waitFor({ timeout: 60000 }).catch(() => {});
const grid = page.getByRole("group", { name: "黑白棋棋盘" });
for (const sq of ["f5", "d6", "c3", "d3", "c4"]) { await grid.getByRole("button", { name: sq, exact: true }).click(); await page.waitForTimeout(800); }
await page.getByRole("button", { name: "后退一步" }).click();
await page.waitForTimeout(2500);
await page.locator(".side").screenshot({ path: "shots/v2/analysis-table.png" });
await browser.close();
