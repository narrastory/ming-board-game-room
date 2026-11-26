import { chromium } from "playwright-core";
const browser = await chromium.launch({ channel: "chrome" });
for (const [lang, w] of [["zh-CN", 1440], ["en-US", 1440]] as const) {
  const page = await browser.newPage({ viewport: { width: w, height: 900 }, locale: lang });
  await page.goto("http://localhost:4173/#/learn");
  await page.getByRole("tab").nth(1).click();
  await page.waitForTimeout(800);
  const s = await page.locator(".bench").boundingBox();
  await page.screenshot({ path: `shots/v3/about-table-${lang}.png`, clip: { x: s!.x - 20, y: s!.y - 40, width: s!.width + 40, height: s!.height + 120 }, fullPage: true });
  const r = await page.locator(".references").boundingBox();
  await page.screenshot({ path: `shots/v3/about-refs-${lang}.png`, clip: { x: r!.x - 20, y: r!.y - 220, width: r!.width + 40, height: r!.height + 260 }, fullPage: true });
  await page.close();
}
await browser.close();
